import type { i18n } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";

function Placeholder() {
  const { t } = useTranslation();
  return <h1>{t("common.appName")}</h1>;
}

export function App({ i18n }: { i18n: i18n }) {
  return (
    <I18nextProvider i18n={i18n}>
      <Placeholder />
    </I18nextProvider>
  );
}
