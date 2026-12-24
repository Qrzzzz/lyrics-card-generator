"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CircleAlert, CircleCheck, TriangleAlert, X } from "lucide-react";
import { MotionPresence, useAppReducedMotion } from "@/components/motion/AppMotionProvider";
import { ActionButton } from "@/components/ui/controls";

export type AppNotification = {
  id: string;
  title: string;
  message: string;
  tone: "success" | "warning" | "error";
  action?: { label: string; run: () => void | Promise<unknown> };
  persistenceSource?: string;
};

/** Callers own the underlying condition; dismissing only hides its notification. */
export function AppNotifications({ notices, closeLabel }: { notices: AppNotification[]; closeLabel: string }) {
  const reduceMotion = useAppReducedMotion();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const activeIds = notices.map((notice) => notice.id).join("\n");
  useEffect(() => {
    const active = new Set(activeIds.split("\n"));
    setDismissed((current) => current.some((id) => !active.has(id)) ? current.filter((id) => active.has(id)) : current);
  }, [activeIds]);
  return (
    <div data-testid="app-notification-stack" className="grid max-h-[22dvh] shrink-0 gap-2 overflow-y-auto empty:hidden">
      <MotionPresence initial={false}>
        {notices.filter((notice) => !dismissed.includes(notice.id)).slice(0, 2).map((notice) => (
          <motion.div key={notice.id} className="min-w-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduceMotion ? 0 : 0.2 }}>
            <NotificationCard notice={notice} closeLabel={closeLabel} onDismiss={() => setDismissed((current) => [...current, notice.id])} />
          </motion.div>
        ))}
      </MotionPresence>
    </div>
  );
}

function NotificationCard({ notice, closeLabel, onDismiss }: { notice: AppNotification; closeLabel: string; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const Icon = notice.tone === "success" ? CircleCheck : notice.tone === "warning" ? TriangleAlert : CircleAlert;
  return (
    <section data-testid="app-notification" data-notification-id={notice.id} data-persistence-source={notice.persistenceSource} data-tone={notice.tone}
      className="glass-panel editor-notice app-text-primary flex min-w-0 items-center gap-2">
      <Icon className="size-[18px] shrink-0" aria-hidden="true" />
      <div role={notice.tone === "error" ? "alert" : "status"} aria-atomic="true"
        className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
        <strong className="mr-3 font-semibold">{notice.title}</strong>
        <span className="app-text-muted">{notice.message}</span>
      </div>
      {notice.action ? <ActionButton variant="ghost" className="editor-notice-action" size="sm" loading={busy} onClick={() => {
        if (busy) return;
        setBusy(true);
        // Keep failed actions visible; persistence owners retain their error state.
        void Promise.resolve().then(() => notice.action?.run()).then(() => {
          if (notice.tone !== "error") onDismiss();
        }).catch(() => undefined).finally(() => setBusy(false));
      }}>{notice.action.label}</ActionButton> : null}
      <button type="button" aria-label={closeLabel} title={closeLabel} onClick={onDismiss}
        className="editor-notice-dismiss control-focus flex size-9 shrink-0 items-center justify-center">
        <X className="size-4" aria-hidden="true" />
      </button>
    </section>
  );
}
