// @vitest-environment happy-dom
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { AddServiceModal } from "./AddServiceModal";
import { CreateServiceBody } from "@repo/contracts";
import { Value } from "@sinclair/typebox/value";
import { getAppTemplate } from "@repo/core";
import { setApiResourceScope } from "@/lib/api/client";
import { imagesApi } from "@/lib/api/images";
import { LOCAL_SERVICE_CATALOG } from "./local-service-catalog";
import type { ServiceRepositorySource } from "./repository-source";
import type { RoutingSettingsCardProps } from "@/components/routing/RoutingSettingsCard";

const h = vi.hoisted(() => ({
  mode: "cloud",
  submit: vi.fn(),
  close: vi.fn(),
  tree: vi.fn(),
  connected: true,
}));
vi.mock("@/lib/api/git", () => ({ gitApi: () => ({ getRepoTree: h.tree }), gitSourcesChangedEvent: (provider: string) => `openship:${provider}-sources-changed` }));
vi.mock("@/lib/api/github", () => ({ githubApi: { getRepoTree: h.tree } }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ deployMode: h.mode }) }));
vi.mock("@/context/CloudContext", () => ({ useCloud: () => ({ connected: h.connected }) }));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: ReactNode }) =>
    isOpen ? children : null,
}));
vi.mock("../UseInProjectModal", () => ({ ProjectConnectionForm: () => null }));
vi.mock("@/components/routing/RoutingSettingsCard", () => ({
  RoutingSettingsCard: (props: RoutingSettingsCardProps) => (
    <button
      type="button"
      onClick={() => {
        props.onExposedChange?.(true);
        props.onExposedPortChange?.("9001");
        props.onDomainTypeChange("custom");
        props.onCustomDomainChange("storage.example.test");
        props.onDomainChange("storage");
      }}
    >
      Configure public route
    </button>
  ),
}));

let host: HTMLDivElement;
let root: Root;
const request = vi.fn();
const copy = baseDictionary.projectDetail.services.addModal;
const envCopy = baseDictionary.projectSettings.envVars;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request.mockImplementation(async () => Response.json({ success: true, images: LOCAL_SERVICE_CATALOG })));
  h.mode = "cloud";
  h.connected = true;
  h.tree.mockResolvedValue({
    data: [
      { path: "apps/api/Dockerfile.prod", type: "file" },
      { path: "apps/api/package.json", type: "file" },
    ],
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  setApiResourceScope("");
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const render = (linkedCloud = false, open = true, repository?: ServiceRepositorySource | null, staging?: boolean) =>
  act(async () =>
    root.render(
      <I18nProvider>
        <AddServiceModal
          staging={staging}
          repository={repository}
          open={open}
          projectName="Example"
          isCloudProject={linkedCloud}
          onClose={h.close}
          onSubmit={h.submit}
        />
      </I18nProvider>,
    ),
  );
async function pick(text: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    node.textContent?.includes(text),
  );
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
}
const submit = () =>
  host
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const edit = (placeholder: string, value: string) =>
  typeInto(host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!, value);
/** The rendered env editor row whose key field holds `key`. */
function envRow(key: string) {
  const row = [...host.querySelectorAll<HTMLElement>("[data-env-index]")].find(
    (node) => node.querySelector<HTMLInputElement>('input[placeholder="KEY"]')?.value === key,
  );
  expect(row, key).toBeDefined();
  return {
    value: row!.querySelector<HTMLInputElement>('input:not([placeholder="KEY"])')!,
    reveal: row!.querySelector<HTMLButtonElement>(`button[aria-label="${envCopy.showValue}"]`),
  };
}
const sentEnv = (call: number): Record<string, string> => h.submit.mock.calls[call]![0].environment;
// Same shape as MinIO's generated root password: 24 random bytes as hex.
const GENERATED = /^[a-f0-9]{48}$/;

it("requests the catalog only on open and submits the server's mirrored image and defaults", async () => {
  const list = vi.spyOn(imagesApi, "list");
  const pending = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(pending.promise);
  await render(false, false);
  expect(list).not.toHaveBeenCalled();
  await render();
  expect(list).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][0].pathname).toMatch(/\/api\/images$/);
  expect(request.mock.calls[0][1].method).toBe("GET");
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(host.textContent).not.toContain("redis:7-alpine");

  const image = "mirror.example.test:5000/team/cache:v3";
  await act(async () => pending.resolve(Response.json({
    success: true, source: "local", cloudConnected: false,
    images: [{ name: "Team cache", image, ports: [6380], defaultEnv: [{ key: "MODE", value: "team" }] }],
  })));
  expect(host.textContent).not.toContain("redis:7-alpine");
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector('[data-icon="bolt"]')).not.toBeNull();
  await pick("Team cache");
  expect(host.querySelector('button[type="submit"]')?.textContent).toBe(copy.addService);
  expect(host.textContent).not.toContain(copy.stagingHint);
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: "team-cache", image, ports: ["6380"], environment: { MODE: "team" },
  }));
  await render(false, false);
  await render();
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain(image);
});

it("selects distinct custom images that have no id or name", async () => {
  const images = [{ image: "registry.test/team/one:v1" }, { image: "registry.test/team/two:v2" }];
  request.mockResolvedValueOnce(Response.json({ success: true, images }));
  await render();
  await pick("one:v1");
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${copy.backToCatalog}"]`)!.click(),
  );
  await pick("two:v2");
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: "two", image: "registry.test/team/two:v2",
  }));
});

it("sanitizes malformed scalar and nested fields from stale catalog responses without crashing", async () => {
  request.mockResolvedValueOnce(Response.json({
    success: true,
    images: [{
      image: "postgres:16-alpine",
      name: { en: "Postgres" },
      description: { text: "db" },
      ports: "5432",
      gpus: "all",
      defaultEnv: [{ key: "FOO", value: { bad: 1 } }],
    }],
  }));
  await render();
  expect(host.textContent).toContain("postgres");
  expect(host.textContent).toContain("postgres:16-alpine");
  await pick("postgres:16-alpine");
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    image: "postgres:16-alpine",
    environment: { FOO: "" },
  }));
  expect(h.submit.mock.calls[0]![0].advanced).toBeUndefined();
});

it("enforces CreateServiceBody contract limits and GPU normalization on malformed catalog entries", async () => {
  h.mode = "local";
  const longId = "a".repeat(121);
  const malformedImages = [
    { id: "bad-gpu-count", image: "team/gpu-count:v1", gpus: { count: { value: 2 } } },
    { id: "bad-gpu-device", image: "team/gpu-device:v1", gpus: [{ deviceIds: [{}] }] },
    { id: "bad-argv", image: "team/argv:v1", commandArgv: ["x".repeat(2001)] },
    { id: "bad-ports", image: "team/ports:v1", ports: Array.from({ length: 51 }, (_, i) => 1000 + i) },
    { id: "bad-volume", image: "team/volume:v1", defaultVolumes: [`vol:/${"a".repeat(500)}`] },
    { id: longId, name: longId, image: "team/long-name:v1" },
  ];
  request.mockImplementation(async () =>
    Response.json({ success: true, images: malformedImages }),
  );
  for (const [index, needle] of [
    "bad-gpu-count",
    "bad-gpu-device",
    "bad-argv",
    "bad-ports",
    "bad-volume",
    "team/long-name:v1",
  ].entries()) {
    await render(false, true);
    await pick(needle);
    await act(async () => { submit(); });
    const payload = h.submit.mock.calls[index]![0];
    expect(Value.Check(CreateServiceBody, payload), needle).toBe(true);
    if (needle === "bad-gpu-count" || needle === "bad-gpu-device") {
      expect(payload.advanced).toBeUndefined();
    }
    if (needle === "bad-argv") {
      expect(payload.commandArgv).toBeUndefined();
    }
    if (needle === "bad-ports") {
      expect(payload.ports).toHaveLength(50);
    }
    if (needle === "bad-volume") {
      expect(payload.volumes).toEqual([]);
    }
    if (needle === "team/long-name:v1") {
      expect(payload.name).toHaveLength(120);
    }
    await render(false, false);
  }
});

it("keeps an intentionally empty server catalog empty without falling back to public images", async () => {
  request.mockResolvedValueOnce(Response.json({ success: true, source: "local", cloudConnected: false, images: [] }));
  await render();
  expect(host.textContent).not.toContain("redis:7-alpine");
  expect(host.textContent).not.toContain("postgres:16-alpine");
  expect(host.textContent).toContain(copy.noMatchesTitle);
  expect(host.textContent).not.toContain(copy.catalogFallbackNotice);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it.each(["rejected", "error-response"])("falls back with notice and generated RabbitMQ credentials on %s", async (mode) => {
  if (mode === "rejected") {
    vi.spyOn(imagesApi, "list").mockRejectedValueOnce(new Error("Offline"));
  } else {
    request.mockResolvedValueOnce(Response.json({ success: false, images: [] }));
  }
  await render();
  expect(host.textContent).toContain(copy.catalogFallbackNotice);
  expect(host.textContent).toContain("postgres:16-alpine");
  expect(LOCAL_SERVICE_CATALOG.every(entry => !entry.logo)).toBe(true);
  expect(host.querySelector("img")).toBeNull();
  await pick("rabbitmq:3-management-alpine");
  expect(envRow("RABBITMQ_DEFAULT_USER").value.value).toBe("app");
  expect(envRow("RABBITMQ_DEFAULT_PASS").value.value).toMatch(GENERATED);
  expect(envRow("RABBITMQ_DEFAULT_PASS").value.value).not.toBe("guest");
});

it("uses the server's startup arguments, volumes and secret hints with the mirrored image", async () => {
  const image = "mirror.test/team/minio/minio:latest";
  request.mockResolvedValueOnce(Response.json({ success: true, images: [{
    id: "minio", image, commandArgv: ["server", "/data", "--console-address", ":9001"],
    defaultVolumes: ["minio_data:/data"], defaultEnv: [{ key: "MINIO_ROOT_PASSWORD", generate: "secret" }],
  }] }));
  await render();
  await pick(image);
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    image, commandArgv: ["server", "/data", "--console-address", ":9001"],
    volumes: ["minio_data:/data"], environment: { MINIO_ROOT_PASSWORD: expect.stringMatching(GENERATED) },
  }));
});

it("keeps managed Cloud restrictions when the API supplies the catalog", async () => {
  request.mockResolvedValueOnce(Response.json({ success: true, images: [
    { image: "team/gpu:v1", gpus: { count: 1 } },
    { image: "team/private:v1", supportsCloud: false },
    { image: "team/public:v1" },
  ] }));
  h.mode = "local";
  await render(true);
  expect(host.textContent).toContain("team/public:v1");
  expect(host.textContent).not.toContain("team/gpu:v1");
  expect(host.textContent).not.toContain("team/private:v1");
});

it.each([
  [[{ driver: "nvidia", count: 1 }]],
  [[{ driver: "nvidia", count: 1 }, { driver: "nvidia", deviceIds: ["1"] }]],
])("preserves GPU request arrays without converting them to indexed objects: %j", async (gpus) => {
  h.mode = "local";
  request.mockResolvedValueOnce(Response.json({
    success: true,
    images: [{ id: "gpu-svc", image: "team/gpu-array:v1", ports: [8080], gpus }],
  }));
  await render(false);
  await pick("team/gpu-array:v1");
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    image: "team/gpu-array:v1",
    advanced: { gpus },
  }));
});

it("discards an old account's catalog even if its response arrives before a remount", async () => {
  const pending = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(pending.promise);
  await render();
  setApiResourceScope("switched-account");
  await act(async () => pending.resolve(Response.json({
    success: true, images: [{ image: "old-team/private:v1" }],
  })));
  expect(host.textContent).not.toContain("old-team/private:v1");
  expect(host.textContent).not.toContain("redis:7-alpine");
});

it.each(["cloud", "local", "linked"])(
  "adds Redis with its persistent volume through the same form (%s)",
  async (mode) => {
    h.mode = mode === "cloud" ? "cloud" : "local";
    await render(mode === "linked");
    await pick("redis:7-alpine");
    await act(async () => {
      submit();
    });
    expect(h.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ image: "redis:7-alpine", volumes: ["redis_data:/data"] }),
    );
    expect(h.close).toHaveBeenCalledOnce();
  },
);
it.each(["cloud", "local", "linked"])(
  "keeps MinIO's entrypoint argv and generates credentials (%s)",
  async (mode) => {
    h.mode = mode === "cloud" ? "cloud" : "local";
    const minio = getAppTemplate("minio")!.services![0]!;
    await render(mode === "linked");
    await pick(minio.image!);
    await act(async () => {
      submit();
    });
    expect(h.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        image: minio.image,
        command: "",
        commandArgv: ["server", "/data", "--console-address", ":9001"],
        volumes: ["minio_data:/data"],
        environment: expect.objectContaining({
          MINIO_ROOT_PASSWORD: expect.stringMatching(/^[a-f0-9]{48}$/),
        }),
      }),
    );
  },
);
it.each(["cloud", "local", "linked"])(
  "starts CockroachDB securely with persistent data and certificates (%s)",
  async (mode) => {
    h.mode = mode === "cloud" ? "cloud" : "local";
    await render(mode === "linked");
    await pick("cockroachdb/cockroach:latest");
    await act(async () => {
      submit();
    });
    expect(h.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        image: "cockroachdb/cockroach:latest",
        command: "",
        commandArgv: ["start-single-node", "--certs-dir=/cockroach/certs"],
        volumes: ["cockroach_data:/cockroach/cockroach-data", "cockroach_certs:/cockroach/certs"],
        environment: {
          COCKROACH_DATABASE: "app",
          COCKROACH_USER: "app",
          COCKROACH_PASSWORD: expect.stringMatching(GENERATED),
        },
        exposed: false,
      }),
    );
  },
);
it("sends the GPU request of Ollama (NVIDIA GPU)", async () => {
  h.mode = "local";
  const name = "Ollama (NVIDIA GPU)";
  await render();
  await pick(name);
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      advanced: { gpus: { driver: "nvidia", count: 1, capabilities: ["gpu"] } },
    }),
  );
});
it("sends no GPU request for plain Ollama or a replacement image", async () => {
  h.mode = "local";
  await render();
  await pick(getAppTemplate("ollama")!.services![0]!.image!);
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0]![0]).not.toHaveProperty("advanced");
});
it("does not carry a catalog GPU request onto a user-selected replacement image", async () => {
  h.mode = "local";
  await render();
  await pick("Ollama (NVIDIA GPU)");
  await edit("postgres:16-alpine", "example/other:v1");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0]![0]).not.toHaveProperty("advanced");
});
it("does not apply catalog argv to a user-selected replacement image", async () => {
  await render();
  await pick(getAppTemplate("minio")!.services![0]!.image!);
  await edit("postgres:16-alpine", "example/custom-storage:v1");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0]![0]).not.toHaveProperty("commandArgv");
});
it("validates a custom service name and image before submitting", async () => {
  await render();
  await pick(copy.customImage);
  await act(async () => {
    submit();
  });
  expect(host.textContent).toContain(copy.serviceNameRequired);
  await edit("postgres", "my-api");
  await act(async () => {
    submit();
  });
  expect(host.textContent).toContain(copy.imageRequired);
  expect(h.submit).not.toHaveBeenCalled();
  await edit("postgres:16-alpine", "registry.example.test/api:v2");
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "my-api", image: "registry.example.test/api:v2" }),
  );
});
it("retains configuration after a failed save and permits retry", async () => {
  h.submit.mockRejectedValueOnce(new Error("Server unavailable"));
  await render();
  await pick("redis:7");
  await act(async () => {
    submit();
  });
  expect(host.textContent).toContain("Server unavailable");
  expect(h.close).not.toHaveBeenCalled();
  const first = h.submit.mock.calls[0]![0];
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[1]![0]).toEqual(first);
  expect(h.close).toHaveBeenCalledOnce();
});
it("prevents duplicate service creation while a save is pending", async () => {
  let resolve!: () => void;
  h.submit.mockReturnValue(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  await render();
  await pick("redis:7-alpine");
  await act(async () => {
    submit();
    submit();
  });
  expect(h.submit).toHaveBeenCalledOnce();
  expect(h.close).not.toHaveBeenCalled();
  await act(async () => resolve());
  expect(h.close).toHaveBeenCalledOnce();
});

it.each(["cloud", "linked"])(
  "does not offer either self-hosted Ollama mode on managed Cloud (%s)",
  async (mode) => {
    h.mode = mode === "cloud" ? "cloud" : "local";
    await render(mode === "linked");
    expect(
      [...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Ollama")),
    ).toBe(false);
  },
);

// #1309: these images exit at first boot when this credential is blank, so a
// default Add saved a crash-looping service. Each now gets a generated value.
it.each([
  {
    image: "postgres:16-alpine",
    key: "POSTGRES_PASSWORD",
    rest: { POSTGRES_USER: "postgres", POSTGRES_DB: "app" },
  },
  { image: "mysql:8", key: "MYSQL_ROOT_PASSWORD", rest: { MYSQL_DATABASE: "app" } },
  { image: "mariadb:11", key: "MARIADB_ROOT_PASSWORD", rest: { MARIADB_DATABASE: "app" } },
  {
    image: "mongo:7",
    key: "MONGO_INITDB_ROOT_PASSWORD",
    rest: { MONGO_INITDB_ROOT_USERNAME: "root" },
  },
  {
    image: "typesense/typesense:26.0",
    key: "TYPESENSE_API_KEY",
    rest: { TYPESENSE_DATA_DIR: "/data" },
  },
])("generates $key for a default $image service", async ({ image, key, rest }) => {
  await render();
  await pick(image);
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledOnce();
  expect(sentEnv(0)).toEqual({ ...rest, [key]: expect.stringMatching(GENERATED) });
});
it("hides a generated password until revealed and lets the operator replace it", async () => {
  await render();
  await pick("postgres:16-alpine");
  const password = envRow("POSTGRES_PASSWORD");
  expect(password.value.type).toBe("password");
  expect(password.value.value).toMatch(GENERATED);
  expect(envRow("POSTGRES_USER").value.type).toBe("text");
  await act(async () => password.reveal!.click());
  expect(envRow("POSTGRES_PASSWORD").value.type).toBe("text");
  await typeInto(envRow("POSTGRES_PASSWORD").value, "operator-chosen");
  await act(async () => {
    submit();
  });
  expect(sentEnv(0).POSTGRES_PASSWORD).toBe("operator-chosen");
});
it("keeps the generated password when a failed save is retried", async () => {
  h.submit.mockRejectedValueOnce(new Error("Server unavailable"));
  await render();
  await pick("postgres:16-alpine");
  await act(async () => {
    submit();
  });
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledTimes(2);
  expect(sentEnv(0).POSTGRES_PASSWORD).toMatch(GENERATED);
  expect(sentEnv(1).POSTGRES_PASSWORD).toBe(sentEnv(0).POSTGRES_PASSWORD);
});
it("generates a different password for each new service", async () => {
  await render();
  await pick("postgres:16-alpine");
  await act(async () => {
    submit();
  });
  // The page closes the modal after a save and reopens it for the next Add.
  await render(false, false);
  await render();
  await pick("postgres:16-alpine");
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledTimes(2);
  expect(sentEnv(1).POSTGRES_PASSWORD).toMatch(GENERATED);
  expect(sentEnv(1).POSTGRES_PASSWORD).not.toBe(sentEnv(0).POSTGRES_PASSWORD);
});
it("sends an entry's catalog values unchanged when it has no generated key", async () => {
  await render();
  await pick("redis:7-alpine");
  await act(async () => {
    submit();
  });
  expect(sentEnv(0)).toEqual({ REDIS_PASSWORD: "" });
});

const repository: ServiceRepositorySource = {
  owner: "example",
  repo: "platform",
  branch: "dev",
  serverId: "server-pat-host",
  projectDirectory: "deploy/compose",
};
it.each(["cloud", "local", "linked"])(
  "creates a repository service with the existing Compose fields (%s)",
  async (mode) => {
    h.mode = mode === "cloud" ? "cloud" : "local";
    await render(mode === "linked", true, repository);
    await pick(copy.repositorySource.title);
    expect(host.textContent).toContain("example/platform");
    expect(host.textContent).toContain("dev");
    expect(h.tree).not.toHaveBeenCalled(); // Browser loads only when opened.
    await edit("api", "worker");
    await edit(".", "apps/api");
    await edit("Dockerfile", "apps/api/Dockerfile.prod");
    await edit("3000", "8080");
    await act(async () => {
      submit();
    });
    expect(h.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "worker",
        build: "../../apps/api",
        dockerfile: "Dockerfile.prod",
        image: "",
        ports: ["8080"],
      }),
    );
    expect(h.submit.mock.calls[0][0]).not.toHaveProperty("kind", "monorepo");
  },
);
it("explains that topology additions wait for review, including repository builds", async () => {
  await render(false, true, repository, true);
  for (const source of [copy.customImage, copy.repositorySource.title]) {
    await pick(source);
    const button = host.querySelector('button[type="submit"]')!;
    expect(button.textContent).toBe("Add to pending changes");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent)
      .toBe("Applied after you review and deploy");
    expect(host.textContent).not.toContain(copy.repositorySource.deployHint);
  }
  await edit("api", "backend");
  await act(async () => { submit(); });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "backend" }));
});

it("browses actual repository folders and files before saving", async () => {
  await render(false, true, repository);
  await pick(copy.repositorySource.title);
  expect(host.textContent).toContain(copy.repositorySource.deployHint);
  expect(host.querySelector('button[type="submit"]')?.textContent).toBe(copy.addService);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(`[aria-label="${copy.repositorySource.browseContext}"]`)!
      .click(),
  );
  expect(h.tree).toHaveBeenCalledWith("example", "platform", "dev", "server-pat-host");
  await pick("apps");
  await pick("api");
  expect(host.querySelector<HTMLInputElement>('input[placeholder="."]')!.value).toBe("apps/api");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(`[aria-label="${copy.repositorySource.browseDockerfile}"]`)!
      .click(),
  );
  await pick("apps");
  await pick("api");
  await pick("Dockerfile.prod");
  expect(host.querySelector<HTMLInputElement>('input[placeholder="Dockerfile"]')!.value).toBe(
    "apps/api/Dockerfile.prod",
  );
  await edit("api", "backend");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0][0]).toMatchObject({
    build: "../../apps/api",
    dockerfile: "Dockerfile.prod",
  });
});
it("explains a missing repository and refuses invalid build paths inline", async () => {
  await render();
  await pick(copy.repositorySource.title);
  expect(host.textContent).toContain(copy.repositorySource.noRepository);
  expect(host.querySelector("form")).toBeNull();
  await render(false, true, repository);
  await pick(copy.repositorySource.title);
  await edit("api", "backend");
  await edit(".", "../outside");
  await act(async () => {
    submit();
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(copy.repositorySource.invalidPath);
  await edit(".", "apps/api");
  await act(async () => {
    submit();
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    copy.repositorySource.outsideContext,
  );
  expect(h.submit).not.toHaveBeenCalled();
});
it("keeps manual paths and permits browsing retry when the repository read fails", async () => {
  h.tree.mockRejectedValueOnce(new Error("Source access unavailable"));
  await render(false, true, repository);
  await pick(copy.repositorySource.title);
  await edit("api", "backend");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(`[aria-label="${copy.repositorySource.browseContext}"]`)!
      .click(),
  );
  expect(host.textContent).toContain("Source access unavailable");
  await pick(baseDictionary.importProject.monorepo.selection.retry);
  await pick("apps");
  await edit(".", ".");
  h.submit.mockRejectedValueOnce(new Error("Cannot save"));
  await act(async () => {
    submit();
  });
  expect(host.textContent).toContain("Cannot save");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[1][0]).toEqual(h.submit.mock.calls[0][0]);
});
it("never carries catalog secrets, argv, or GPU requests into repository builds", async () => {
  await render(false, true, repository);
  await pick(getAppTemplate("minio")!.services![0]!.image!);
  await pick(copy.repositorySource.title);
  await edit("api", "backend");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0][0]).toMatchObject({
    image: "",
    build: "../..",
    dockerfile: "Dockerfile",
    environment: {},
    volumes: [],
  });
  expect(h.submit.mock.calls[0][0]).not.toHaveProperty("commandArgv");
  expect(h.submit.mock.calls[0][0]).not.toHaveProperty("advanced");
});
it.each(["catalog", "repository", "image"])(
  "does not carry public routing to a different %s service",
  async (source) => {
    await render(false, true, repository);
    await pick(getAppTemplate("minio")!.services![0]!.image!);
    await pick("Configure public route");
    if (source === "catalog") {
      await act(async () =>
        host.querySelector<HTMLButtonElement>(`[aria-label="${copy.backToCatalog}"]`)!.click(),
      );
      await pick("redis:7-alpine");
    } else {
      await pick(source === "repository" ? copy.repositorySource.title : copy.customImage);
      await edit(source === "repository" ? "api" : "postgres", "backend");
      if (source === "image") await edit("postgres:16-alpine", "example/api:v1");
    }
    await act(async () => {
      submit();
    });
    expect(h.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        exposed: false,
        exposedPort: undefined,
        domain: undefined,
        customDomain: undefined,
        domainType: "free",
      }),
    );
  },
);
it("preserves edited fields and generated credentials when returning to the same catalog item", async () => {
  await render();
  await pick("postgres:16-alpine");
  const password = envRow("POSTGRES_PASSWORD").value.value;
  await edit("postgres", "orders");
  await edit("5432", "5433");
  await pick("Configure public route");
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`[aria-label="${copy.backToCatalog}"]`)!.click(),
  );
  await pick("postgres:16-alpine");
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      name: "orders",
      ports: ["5433"],
      environment: expect.objectContaining({ POSTGRES_PASSWORD: password }),
      exposed: true,
      exposedPort: "9001",
      customDomain: "storage.example.test",
      domainType: "custom",
    }),
  );
});
it("discards the source draft when the project repository changes", async () => {
  await render(false, true, repository);
  await pick(copy.repositorySource.title);
  await edit("api", "old-service");
  await render(false, true, { ...repository, repo: "another" });
  await pick(copy.repositorySource.title);
  expect(host.textContent).toContain("example/another");
  expect(host.querySelector<HTMLInputElement>('input[placeholder="api"]')!.value).toBe("");
});
it("defaults new routing to custom domains without a Cloud connection", async () => {
  h.connected = false;
  await render();
  await pick("redis:7-alpine");
  await act(async () => {
    submit();
  });
  expect(h.submit.mock.calls[0][0].domainType).toBe("custom");
});

it("allows saving when the parent sets the request scope during mount", async () => {
  function Parent() {
    useLayoutEffect(() => {
      setApiResourceScope("newly-mounted-account");
    }, []);
    return (
      <I18nProvider>
        <AddServiceModal open projectName="Example" onClose={h.close} onSubmit={h.submit} />
      </I18nProvider>
    );
  }
  await act(async () => root.render(<Parent />));
  await pick("redis:7-alpine");
  await act(async () => {
    submit();
  });
  expect(h.submit).toHaveBeenCalledOnce();
});

it("handles malformed optional ports metadata from the Cloud image catalog without crashing", async () => {
  request.mockResolvedValueOnce(
    Response.json({
      success: true,
      images: [
        {
          id: "postgres",
          name: "PostgreSQL",
          image: "postgres:16-alpine",
          ports: "5432",
        },
      ],
    }),
  );
  await render();
  await pick("postgres:16-alpine");
  expect(host.querySelector("form")).not.toBeNull();
});

it("updates the data store hint as a custom image and writable mount are edited", async () => {
  await render();
  await pick(copy.customImage);
  const store = baseDictionary.projectSettings.dataStore;
  await edit("postgres:16-alpine", "registry.test:5000/team/pgvector/pgvector:pg16@sha256:abc");
  expect(host.textContent).toContain(store.badge);
  expect(host.textContent).toContain(store.noVolume);
  await pick(copy.addVolume);
  await edit("volume_name", "data");
  expect(host.textContent).toContain(store.noVolume);
  await edit("/path/in/container", "/var/lib/postgresql/data");
  expect(host.textContent).not.toContain(store.noVolume);
  expect(host.textContent).toContain(store.badge);
  await edit("postgres:16-alpine", "registry.test/postgres-exporter");
  expect(host.textContent).not.toContain(store.badge);
});

it("shows the data store badge without warning for a catalog volume", async () => {
  await render();
  await pick("redis:7");
  expect(host.textContent).toContain(baseDictionary.projectSettings.dataStore.badge);
  expect(host.textContent).not.toContain(baseDictionary.projectSettings.dataStore.noVolume);
});
