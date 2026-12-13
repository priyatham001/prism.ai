export interface EmailSendResult {
  delivered: boolean;
  providerConfigured: boolean;
  error?: string;
}

export function isEmailDeliveryConfigured(): boolean {
  return Boolean(process.env['RESEND_API_KEY']?.trim() && process.env['EMAIL_FROM']?.trim());
}

/**
 * Sends real transactional auth emails (verification & password recovery) via Resend
 * when RESEND_API_KEY and EMAIL_FROM are configured in Settings > Secrets.
 */
export async function sendAuthEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<EmailSendResult> {
  const apiKey = process.env['RESEND_API_KEY']?.trim();
  const from = process.env['EMAIL_FROM']?.trim();

  if (!apiKey || !from) {
    return {
      delivered: false,
      providerConfigured: false,
    };
  }

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => 'Email delivery error');
      return {
        delivered: false,
        providerConfigured: true,
        error: errText,
      };
    }

    return { delivered: true, providerConfigured: true };
  } catch (err) {
    return {
      delivered: false,
      providerConfigured: true,
      error: err instanceof Error ? err.message : 'Network error sending email',
    };
  }
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
