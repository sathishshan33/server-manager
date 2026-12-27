import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { AppError } from './errors.js';

export function isSmtpConfigured(): boolean {
  return Boolean(config.smtp.host);
}

async function sendTwoFactorCodeEmail(
  to: string,
  code: string,
  options: { subject: string; heading: string },
): Promise<void> {
  if (!config.smtp.host) {
    throw new AppError(
      'SMTP is not configured. Set SERVER_MANAGER_SMTP_HOST (and credentials) in .env to send 2FA emails.',
      { statusCode: 503, code: 'smtp_not_configured' },
    );
  }

  const transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    auth:
      config.smtp.user || config.smtp.pass
        ? { user: config.smtp.user, pass: config.smtp.pass }
        : undefined,
  });

  try {
    await transporter.sendMail({
      from: config.smtp.from,
      to,
      subject: options.subject,
      text: [
        options.heading,
        '',
        `  ${code}`,
        '',
        'This 6-digit code expires in 2 minutes.',
        'If you did not request this code, check your Server-manager session immediately.',
      ].join('\n'),
    });
  } finally {
    transporter.close();
  }
}

export async function sendFirewallTwoFactorEmail(to: string, code: string): Promise<void> {
  return sendTwoFactorCodeEmail(to, code, {
    subject: 'Server-manager Firewall 2FA Verification Code',
    heading: 'Your Server-manager Firewall verification code is:',
  });
}

export async function sendProjectFilesTwoFactorEmail(
  to: string,
  code: string,
  projectName: string,
): Promise<void> {
  return sendTwoFactorCodeEmail(to, code, {
    subject: `Server-manager Files 2FA Code — ${projectName}`,
    heading: `Your Server-manager verification code to unlock Files for "${projectName}" is:`,
  });
}
