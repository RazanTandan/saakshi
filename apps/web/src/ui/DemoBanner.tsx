import { useTranslation } from "react-i18next";
import type { DemoInfo } from "../lib/demo.ts";

/** Shown on every page of the public demo (Spec 06 §4). */
export function DemoBanner({ demo }: { demo: DemoInfo | null | undefined }) {
  const { t } = useTranslation();
  if (demo === null || demo === undefined) return null;
  return (
    <p className="banner banner-demo" role="note">
      {t("demo.banner", { minutes: Math.round(demo.timelockSec / 60) })}
    </p>
  );
}
