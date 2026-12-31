import { getMessages } from "../../i18n/index.js";

/**
 * Shared formatting dropdown <option> list used by both dedicated composer/edit pages
 * and the unified floating compose/edit modal.
 */
export function FormatInsertOptions({ locale }: { locale: string }) {
  const t = getMessages(locale);
  return (
    <>
      <option value="" selected>
        {t.formatInsertPlaceholder}
      </option>
      <option value="bold">{t.formatBold}</option>
      <option value="italic">{t.formatItalic}</option>
      <option value="strike">{t.formatStrike}</option>
      <option value="underline">{t.formatUnderline}</option>
      <option value="ruby">{t.formatRuby}</option>
      <option value="small">{t.formatSmall}</option>
      <option value="sup">{t.formatSup}</option>
      <option value="sub">{t.formatSub}</option>
      <option value="quote">{t.formatQuote}</option>
      <option value="code">{t.formatCode}</option>
      <option value="hr">{t.formatHr}</option>
    </>
  );
}
