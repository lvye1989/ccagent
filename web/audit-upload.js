// Raw file bytes and JSON transport sizes differ. Keep the browser, worker and
// on-disk source reader on the same limits, independently of saved run data.
export const AUDIT_PDF_MB = 50;
export const AUDIT_MARKDOWN_MB = 24;
export const AUDIT_PDF_BYTES = AUDIT_PDF_MB * 1024 * 1024;
export const AUDIT_PDF_BASE64 = Math.ceil(AUDIT_PDF_BYTES / 3) * 4;
export const AUDIT_BODY_BYTES = AUDIT_PDF_BASE64 + 4096;
export const auditFileBytes = name => /\.pdf$/iu.test(name) ? AUDIT_PDF_BYTES : AUDIT_MARKDOWN_MB * 1024 * 1024;
export const auditSizeHint = "PDF 不超过 " + AUDIT_PDF_MB + " MB，Markdown 不超过 " + AUDIT_MARKDOWN_MB + " MB";
