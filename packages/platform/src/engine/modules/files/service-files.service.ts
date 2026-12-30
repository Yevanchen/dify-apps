import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Readable } from "node:stream";
import { resolveExecutor, scopeVolumeBinds, type BackupExecutor, type ServiceHandle } from "@repo/adapters";
import { FILE_EDITOR_BYTES, type FileEntry, type FilePersistence, type FileVersion } from "@repo/contracts";
import { AppError, NotFoundError, parseVolumeMount, isHostPathSource, withTimeout } from "@repo/core";
import { repos, type Project } from "@repo/db";
import { findActiveDeployment } from "../../lib/active-deployment";
import { disposeRuntime, resolveDeploymentRuntime } from "../../lib/deployment-runtime";
import { assertNotControlPlane } from "../../lib/resource-access";
import { containerIdForService, liveContainerStateWithRuntime } from "../services/service-container";
import type { FileStore } from "./index";
import { checkSize, conflict, editorFile, filePath, isProtected, protectedPath, unreachable } from "./path-safety";

const stopped = () => new AppError("Start the container to browse its files.", 409, "CONTAINER_STOPPED");
const maxEntries = 10_000;
const execOptions = { timeoutMs: 30_000 };
type Transport = Pick<BackupExecutor, "execStream" | "pipeIntoCommand">;

export async function openServiceFiles(project: Project, serviceId: string): Promise<FileStore> {
  assertNotControlPlane(project);
  const service = await repos.service.findById(serviceId);
  if (!service || service.projectId !== project.id) throw new NotFoundError("Service");
  const deployment = await findActiveDeployment(project);
  if (!deployment) throw stopped();
  const { runtime } = await resolveDeploymentRuntime({
    projectId: project.id, organizationId: project.organizationId,
    meta: { ...(deployment.meta as Record<string, unknown> | null), runtimeMode: "docker" },
  });
  try {
    // Bare's executor runs on the host. Only a Docker-backed, isolated exec
    // with verified service identity can carry file operations.
    if (!runtime.supports("isolatedExec") || runtime.name !== "docker") throw unreachable();
    const live = await withTimeout(liveContainerStateWithRuntime(runtime, {
      projectId: project.id, slug: project.slug, service,
      tracked: await containerIdForService(deployment, service),
    }, { requireLiveQuery: true, tiers: ["label", "name", "trackedId"] }), 15_000, "Container query timed out");
    if (!live.containerId || live.running === false) throw stopped();
    const handle: ServiceHandle = {
      id: service.id, projectId: project.id, projectSlug: project.slug, name: service.name,
      image: service.image, env: {}, volumes: service.volumes ?? [],
      namespaceVolumes: service.namespaceVolumes, containerId: live.containerId,
    };
    return serviceFiles(handle, resolveExecutor(runtime.name, runtime), () => disposeRuntime(runtime));
  } catch (error) {
    disposeRuntime(runtime);
    throw error;
  }
}

function mountsFor(service: ServiceHandle) {
  return scopeVolumeBinds(service.projectSlug, service.volumes, service.namespaceVolumes)
    .map(parseVolumeMount)
    .filter(mount => mount.target.startsWith("/"))
    .map(({ target, source }) => ({
      mountPath: posix.normalize(target).replace(/\/$/, "") || "/",
      // Never expose a daemon host path as a display name.
      label: !source || isHostPathSource(source) ? target : source,
      secret: isProtected("/" + source.replace(/^\/+/, "")),
    }))
    .sort((a, b) => b.mountPath.length - a.mountPath.length);
}

const within = (path: string, parent: string) => parent === "/" || path === parent || path.startsWith(parent + "/");

// Static script, argv only. Pin the physical parent before acting on a
// relative leaf. Refuse links (including dangling links on create), special
// devices and hard-linked files. Reads use the checked descriptor throughout.
// 40 = protected, 41 = missing, 42 = version/kind conflict, 43 = permission.
const script = String.raw`
set -eu
op=$1 path=$2 parent=$3 leaf=$4
[ "$(realpath "$parent")" = "$parent" ] || exit 40
cd -P "$parent" || exit 43
[ "$(pwd -P)" = "$parent" ] || exit 40
file="./$leaf"
check() {
  [ ! -L "$file" ] || exit 40
  if [ -e "$file" ]; then
    [ "$(realpath "$file")" = "$path" ] || exit 40
    if [ ! -d "$file" ]; then
      [ -f "$file" ] && [ "$(stat -c %h "$file")" = 1 ] || exit 40
    fi
  elif [ "$op" != write ]; then exit 41
  fi
}
check
case "$op" in
  list)
    [ -d "$file" ] || exit 42
    cd -P "$file" || exit 43
    [ "$(pwd -P)" = "$path" ] || exit 40
    find . -mindepth 1 -maxdepth 1 -exec sh -c '
      for f do
        info=$(stat -c "%f %s %y" "$f") || exit 1
        printf "%s\0%s\0" "$f" "$info"
      done
    ' files {} + || exit 43
    ;;
  read|info|download)
    [ -f "$file" ] || exit 42
    exec 3< "$file"
    [ ! -L "$file" ] && [ "$(stat -c %i "$file")" = "$(stat -Lc %i /dev/fd/3)" ] || exit 40
    if [ -d /proc/self/fd ]; then
      [ "$(realpath /proc/self/fd/3)" = "$path" ] || exit 40
    fi
    if [ "$op" = download ]; then cat <&3; exit; fi
    size=$(stat -Lc %s /dev/fd/3)
    printf '%s %s\n' "$size" "$(stat -Lc %y /dev/fd/3)"
    if [ "$op" = read ] && [ "$size" -le "$5" ]; then head -c "$5" <&3; fi
    ;;
  write)
    umask 077
    tmp=$(mktemp ./.openship-files-XXXXXXXX) || exit 43
    trap 'rm -f "$tmp"' EXIT
    cat > "$tmp" || exit 43
    [ "$(stat -c %s "$tmp")" = "$5" ] || exit 42
    # Serialize the compare and rename across API replicas sharing the mount.
    mkdir .openship-files-lock 2>/dev/null || exit 42
    trap 'rm -f "$tmp"; rmdir .openship-files-lock' EXIT
    check
    if [ -e "$file" ]; then
      [ -f "$file" ] && [ -n "$6$7" ] || exit 42
      if [ -n "$6" ]; then
        digest=$(sha256sum < "$file") || exit 43
        [ "$digest" = "$6  -" ] || exit 42
      fi
      [ -z "$7" ] || [ "$(stat -c %y "$file")" = "$7" ] || exit 42
      [ -w "$file" ] || exit 43
      owner=$(stat -c %u:%g "$file")
      [ "$(stat -c %u:%g "$tmp")" = "$owner" ] || chown "$owner" "$tmp" || exit 43
      chmod "$(stat -c %a "$file")" "$tmp" || exit 43
      check
      mv -fT "$tmp" "$file" || exit 43
    else
      [ -z "$6$7" ] || exit 42
      ln -T "$tmp" "$file" || exit 42
    fi
    ;;
  count|remove)
    if [ "$5" = dir ]; then [ -d "$file" ] || exit 42
    else [ -f "$file" ] || exit 42; fi
    if [ "$op" = count ]; then
      find "$file" -exec stat -c '%f %s' {} + || exit 43
    else
      [ "$path" != / ] || exit 40
      protected=$(find "$file" \( -iname .env -o -iname '.env.*' -o -iname .ssh -o -iname .aws -o -iname .docker -o -iname .kube -o -name '.openship-files-*' \) -print) || exit 43
      [ -z "$protected" ] || exit 40
      check
      if [ "$5" = dir ]; then rm -rf "$file" || exit 43
      else rm -f "$file" || exit 43; fi
    fi
    ;;
esac`;

function checkExit(code: number) {
  if (code === 40) throw protectedPath();
  if (code === 41) throw new NotFoundError("File");
  if (code === 42) throw conflict();
  if (code === 43) throw new AppError("Check the file permissions.", 403, "FILE_ACCESS_DENIED");
  if (code !== 0) throw unreachable();
}

function kindOf(mode: string) {
  switch (parseInt(mode, 16) & 0xf000) {
    case 0x4000: return "dir";
    case 0x8000: return "file";
    case 0xa000: return "symlink";
  }
}

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export function serviceFiles(service: ServiceHandle, exec: Transport, dispose: () => void): FileStore {
  const mounts = mountsFor(service);
  function persistence(path: string): FilePersistence {
    const mount = mounts.find(m => within(path, m.mountPath));
    if (mount?.secret) throw protectedPath();
    return mount ? { persistent: true, kind: "volume", label: mount.label, mountPath: mount.mountPath }
      : { persistent: false, kind: "ephemeral" };
  }
  function command(op: string, path: string, ...args: string[]) {
    if (mounts.some(m => m.secret && within(path, m.mountPath))) throw protectedPath();
    if (op === "remove" && (["/etc", "/run", "/var", "/var/run"].includes(path) ||
        mounts.some(m => within(m.mountPath, path)))) throw protectedPath();
    return ["sh", "-c", script, "files", op, path, posix.dirname(path), posix.basename(path) || ".", ...args];
  }
  async function capture(cmd: string[], limit = 4 * 1024 * 1024) {
    const { stdout, awaitExit } = await exec.execStream(service, cmd, execOptions);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stdout) {
      size += chunk.length;
      if (size > limit) throw new AppError("This folder is too large to inspect.", 413, "FOLDER_TOO_LARGE");
      chunks.push(chunk);
    }
    checkExit((await awaitExit).code);
    return Buffer.concat(chunks);
  }
  async function save(raw: string, bytes: Uint8Array, version: FileVersion = {}) {
    const path = filePath(raw, "container");
    checkSize(bytes.length);
    const result = await exec.pipeIntoCommand(service, command("write", path, String(bytes.length),
      version.expectedEtag ?? "", version.expectedMtime ?? ""), Readable.from([bytes]), execOptions);
    checkExit(result.code);
    return { path, size: bytes.length, etag: digest(bytes) };
  }
  return {
    dispose,
    async list(raw) {
      const path = filePath(raw, "container", "list");
      const fields = (await capture(command("list", path))).toString().split("\0");
      const entries: FileEntry[] = [];
      for (let i = 0; i < fields.length - 1; i += 2) {
        const name = fields[i].slice(2);
        const match = /^([a-f\d]+) (\d+) (.+)$/i.exec(fields[i + 1]);
        if (!match || !name || name.includes("/")) throw unreachable();
        const kind = kindOf(match[1]);
        if (!kind) continue;
        const child = posix.join(path, name);
        try {
          filePath(child, "container");
          persistence(child);
        } catch {
          // diagnostics-ignore: unaddressable and protected entries must not appear in listings.
          continue;
        }
        if (entries.length === maxEntries) return { path, entries, truncated: true, persistence: persistence(path) };
        entries.push({ name, path: child, kind, size: Number(match[2]), mtime: match[3] });
      }
      return { path, entries, persistence: persistence(path) };
    },
    async read(raw) {
      const path = filePath(raw, "container");
      const output = await capture(command("read", path, String(FILE_EDITOR_BYTES)), FILE_EDITOR_BYTES + 256);
      const split = output.indexOf(10);
      const header = /^(\d+) (.+)$/.exec(output.toString("utf8", 0, split));
      if (!header) throw unreachable();
      const bytes = output.subarray(split + 1);
      const size = Number(header[1]);
      return editorFile({ path, size, mtime: header[2], persistence: persistence(path),
        etag: size === bytes.length ? digest(bytes) : undefined }, bytes);
    },
    async write(path, content, version) {
      checkSize(Buffer.byteLength(content), true);
      return save(path, Buffer.from(content), version);
    },
    upload: save,
    async download(raw) {
      const path = filePath(raw, "container");
      const info = await capture(command("info", path, "0"));
      const size = Number(info.toString().split(" ")[0]);
      if (!Number.isSafeInteger(size) || size < 0) throw unreachable();
      const { stdout, awaitExit } = await exec.execStream(service, command("download", path), { timeoutMs: 300_000 });
      const body = Readable.from((async function* () {
        let received = 0;
        for await (const chunk of stdout) {
          received += chunk.length;
          if (received > size) throw conflict();
          yield chunk;
        }
        checkExit((await awaitExit).code);
        if (received !== size) throw conflict();
      })(), { objectMode: false });
      body.once("close", () => stdout.destroy());
      return { body, size };
    },
    async statCount(raw, kind) {
      const path = filePath(raw, "container", kind);
      const counts = { files: 0, dirs: 0, totalBytes: 0 };
      const data = await capture(command("count", path, kind));
      for (const row of data.toString().trim().split("\n")) {
        const [mode, size] = row.split(" ");
        if (!size || !Number.isSafeInteger(Number(size))) throw unreachable();
        if (kindOf(mode) === "dir") counts.dirs++;
        else {
          counts.files++;
          counts.totalBytes += Number(size);
        }
      }
      if (kind === "dir") counts.dirs--;
      return counts;
    },
    async remove(raw, kind) {
      await capture(command("remove", filePath(raw, "container", kind), kind));
    },
  };
}
