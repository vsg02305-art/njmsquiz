const OTP_MESSAGE = (code) => `Your NJMS Quiz Up verification code is ${code}. It expires in 5 minutes. Do not share it with anyone.`;

export function smsProvider() {
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
    return 'twilio';
  }
  if (process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID) {
    return 'msg91';
  }
  return 'demo';
}

export function isDemoOtpMode() {
  return smsProvider() === 'demo';
}

async function sendViaTwilio(mobile, code) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  const body = new URLSearchParams({
    To: `+91${mobile}`,
    From: from,
    Body: OTP_MESSAGE(code)
  });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Twilio SMS failed (${res.status}): ${detail.slice(0, 200)}`);
  }
}

async function sendViaMsg91(mobile, code) {
  const authKey = process.env.MSG91_AUTH_KEY;
  const templateId = process.env.MSG91_TEMPLATE_ID;
  const res = await fetch('https://control.msg91.com/api/v5/flow/', {
    method: 'POST',
    headers: {
      authkey: authKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      template_id: templateId,
      sender: process.env.MSG91_SENDER_ID || undefined,
      recipients: [{ mobiles: `91${mobile}`, otp: code, name: 'Participant' }]
    })
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`MSG91 SMS failed (${res.status}): ${detail.slice(0, 200)}`);
  }
}

/**
 * Send an OTP over the configured SMS provider.
 * In demo mode (no provider credentials) the code is returned to the caller
 * so the UI can show it on screen, clearly labelled as demo mode.
 */
export async function sendOtpSms(mobile, code) {
  const provider = smsProvider();
  if (provider === 'demo') {
    console.log(`[NJMS Quiz Up] Demo OTP for +91${mobile}: ${code}`);
    return { provider: 'demo', demo: true, demoCode: code };
  }
  if (provider === 'twilio') await sendViaTwilio(mobile, code);
  else await sendViaMsg91(mobile, code);
  return { provider, demo: false, demoCode: null };
}
