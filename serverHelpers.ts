export function sanitizeApiKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned === "MY_GEMINI_API_KEY") {
    return undefined;
  }
  return cleaned;
}

export function extractFriendlyGeminiError(
  err: unknown,
  apiKey: string | undefined
): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (!apiKey) {
    return {
      status: 500,
      message:
        "کلید GEMINI_API_KEY تنظیم نشده است. در اجرای لوکال آن را داخل فایل .env یا .env.local قرار دهید (نه .gitignore) و در AI Studio از بخش Settings > Secrets اضافه کنید.",
    };
  }
  if (lower.includes("location is not supported")) {
    return {
      status: 403,
      message: `موقعیت جغرافیایی (IP) فعلی برای استفاده از Gemini API پشتیبانی نمی‌شود. برای اجرای لوکال از VPN یا تغییر IP به کشور مجاز استفاده کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
    return {
      status: 403,
      message: `کلید GEMINI_API_KEY معتبر نیست. لطفاً کلید را در فایل .env (اجرای لوکال) یا در بخش Settings > Secrets بررسی کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("permission_denied") || lower.includes("403")) {
    return {
      status: 403,
      message: `دسترسی کلید جمینای تایید نشد. لطفاً کلید API را در بخش Settings > Secrets یا فایل .env و همچنین وضعیت IP/VPN خود را بررسی کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("resource_exhausted") || lower.includes("429")) {
    return {
      status: 429,
      message:
        "سهمیه درخواست جمینای موقتاً تکمیل شده است. لطفاً چند لحظه بعد دوباره تلاش کنید یا در بخش Settings > Secrets کلید دارای صورت‌حساب انتخاب کنید.",
    };
  }
  if (
    lower.includes("503") ||
    lower.includes("high demand") ||
    lower.includes("unavailable")
  ) {
    return {
      status: 503,
      message: "سرویس مدل جمینای موقتاً شلوغ است. لطفاً چند لحظه بعد دوباره تلاش کنید.",
    };
  }
  return {
    status: 500,
    message: `خطا در ارتباط با سرویس جمینای: ${rawMessage}`,
  };
}
