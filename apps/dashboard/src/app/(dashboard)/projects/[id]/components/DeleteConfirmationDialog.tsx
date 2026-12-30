"use client";

import { Icon as UiIcon } from "@repo/ui/icons";
import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { useEffect, useId, useRef, useState } from "react";
import { interpolate, useI18n } from "@/components/i18n-provider";
import { WarningCallout } from "@/components/shared/WarningCallout";
import { SkeletonBlock, SkeletonRegion } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/button";
import { servicesApi, type ServiceReference } from "@/lib/api/services";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  deleting?: boolean;
} & (
  | { projectName: string; service?: never }
  | { projectName?: never; service: { projectId: string; id: string; name: string } }
);

// A new opening or target always starts with a pending read. A previous
// service's "no references" result must never enable this delete button.
export const DeleteConfirmationDialog = (props: Props) =>
  props.isOpen ? (
    <OpenDialog
      key={props.service ? `${props.service.projectId}:${props.service.id}` : "project"}
      {...props}
    />
  ) : null;

function OpenDialog({ onClose, onConfirm, projectName, service, deleting }: Props) {
  const { t, locale } = useI18n();
  const guard = t.projectSettings.deleteGuard;
  const detail = t.projectDetail.services.detail;
  const copy = t.projectSettings.deleteDialog;
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [references, setReferences] = useState<ServiceReference[] | "loading" | "failed">(
    service ? "loading" : [],
  );
  const projectId = service?.projectId;
  const serviceId = service?.id;

  useEffect(() => {
    if (!projectId || !serviceId) return;
    let active = true;
    servicesApi.getReferences(projectId, serviceId).then(
      (result) => {
        if (active)
          setReferences(
            result.success && Array.isArray(result.references) ? result.references : "failed",
          );
      },
      (error) => {
        observeCaughtError(
          error,
          "dashboard/app/(dashboard)/projects/[id]/components/DeleteConfirmationDialog",
        );
        if (active) setReferences("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, serviceId]);

  useEffect(() => {
    const previousFocus = document.activeElement;
    cancelRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  const warning =
    references === "failed"
      ? guard.failed
      : Array.isArray(references) && references.length
        ? interpolate(guard.referenced, {
            services: new Intl.ListFormat(locale, { type: "conjunction" }).format(
              references.map((row) => {
                const keys = row.via.includes("depends_on")
                  ? [...row.envKeys, "depends_on"]
                  : row.envKeys;
                return `${row.referencingServiceName} (${keys.join(", ")})`;
              }),
            ),
          })
        : null;
  const close = () => {
    if (!deleting) onClose();
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className="fixed inset-0 bg-[var(--th-overlay)] backdrop-blur-sm flex items-center justify-center p-4 z-50"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "Tab") {
            if (confirmRef.current?.disabled) {
              event.preventDefault();
              cancelRef.current?.focus();
            } else if (event.shiftKey && document.activeElement === cancelRef.current) {
              event.preventDefault();
              confirmRef.current?.focus();
            } else if (!event.shiftKey && document.activeElement === confirmRef.current) {
              event.preventDefault();
              cancelRef.current?.focus();
            }
          }
        }}
        className="max-h-[90vh] overflow-y-auto bg-card border border-border rounded-xl p-6 max-w-md w-full shadow-2xl"
      >
        <div className="flex items-center mb-4">
          <div className="p-2 bg-danger-bg rounded-lg me-3 border border-danger-border">
            <UiIcon name="warning" className="h-6 w-6 text-danger" />
          </div>
          <h3 id={titleId} className="text-lg font-semibold text-foreground">
            {service ? detail.deleteTitle : copy.title}
          </h3>
        </div>
        <div id={descriptionId} className="mb-6 space-y-3 break-words">
          <p className="text-muted-foreground">
            {service ? (
              interpolate(detail.deleteBody, { name: service.name })
            ) : (
              <>
                {copy.bodyPrefix}
                <strong className="text-foreground">{projectName}</strong>
                {copy.bodySuffix}
              </>
            )}
          </p>
          {references === "loading" && (
            <SkeletonRegion label={guard.checking}>
              <SkeletonBlock className="h-12 w-full" />
            </SkeletonRegion>
          )}
          {warning && (
            <div role="alert">
              <WarningCallout title={warning} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            disabled={deleting}
            onClick={close}
          >
            {service ? detail.deleteCancel : copy.cancel}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant="destructive"
            className="h-auto whitespace-normal break-all"
            disabled={deleting || references === "loading"}
            onClick={onConfirm}
          >
            {deleting && <UiIcon name="spinner" className="motion-safe:animate-spin" />}
            {service
              ? warning
                ? interpolate(guard.anyway, { name: service.name })
                : detail.deleteConfirm
              : copy.delete}
          </Button>
        </div>
      </div>
    </div>
  );
}
