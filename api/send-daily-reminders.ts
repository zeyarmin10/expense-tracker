import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { NotificationTokenRecord } from './notification-utils.js';
import {
  applyCors,
  getFirebaseAccessToken,
  handleOptions,
  readNotificationTokens,
  requireSecret,
  sendToTokens,
} from './notification-utils.js';

interface ReminderSendResult {
  sent: number;
  failed: number;
  errors: string[];
}

const DEFAULT_TIMEZONE = 'Asia/Yangon';

/** 'YYYY-MM-DD' for `date` in `timeZone` (en-CA formats dates that way). */
function dateKeyIn(timeZone: string, date: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }
}

/**
 * What to send this device: nothing when today already has a record (the
 * reminder would nag someone who did it), a streak line when a run of two or
 * more days ends yesterday, else the plain reminder (streak 0).
 */
function reminderFor(token: NotificationTokenRecord, now: Date): { skip: boolean; streak: number } {
  const timeZone = token.timezone || DEFAULT_TIMEZONE;
  const today = dateKeyIn(timeZone, now);
  if (token.lastEntryDate && token.lastEntryDate >= today) {
    return { skip: true, streak: 0 };
  }
  const yesterday = dateKeyIn(timeZone, new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const days = Number(token.streakDays) || 0;
  return { skip: false, streak: token.streakEndDate === yesterday && days >= 2 ? days : 0 };
}

const MYANMAR_DIGITS = '၀၁၂၃၄၅၆၇၈၉';
const toMyanmarDigits = (n: number) => String(n).replace(/\d/g, d => MYANMAR_DIGITS[Number(d)]);

function splitTokensByLanguage(tokens: NotificationTokenRecord[]): {
  english: NotificationTokenRecord[];
  myanmar: NotificationTokenRecord[];
} {
  return tokens.reduce(
    (groups, token) => {
      if (token.language?.toLowerCase().startsWith('en')) {
        groups.english.push(token);
      } else {
        groups.myanmar.push(token);
      }

      return groups;
    },
    {
      english: [] as NotificationTokenRecord[],
      myanmar: [] as NotificationTokenRecord[],
    },
  );
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  applyCors(response);
  if (handleOptions(request, response)) {
    return;
  }

  if (request.method !== 'GET' && request.method !== 'POST') {
    return response.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!requireSecret(request, response, process.env['CRON_SECRET'], 'CRON_SECRET')) {
    return;
  }

  try {
    const accessToken = await getFirebaseAccessToken();
    const tokens = await readNotificationTokens(accessToken, {
      dailyOnly: true,
    });

    if (tokens.length === 0) {
      return response.status(200).json({
        message: 'No users have daily reminders enabled',
        sent: 0,
        failed: 0,
      });
    }

    const now = new Date();
    let skipped = 0;
    // Devices that still need a reminder, grouped by streak length (0 = none)
    // so each group shares one message.
    const byStreak = new Map<number, NotificationTokenRecord[]>();
    for (const token of tokens) {
      const { skip, streak } = reminderFor(token, now);
      if (skip) {
        skipped += 1;
        continue;
      }
      byStreak.set(streak, [...(byStreak.get(streak) || []), token]);
    }

    const results: ReminderSendResult[] = [];
    // ?add opens the add form straight away: one tap from the notification to typing.
    const sharedLink = process.env['DAILY_REMINDER_LINK'] || '/expense?add=reminder';
    let myanmarCount = 0;
    let englishCount = 0;

    for (const [streak, group] of byStreak) {
      const { english, myanmar } = splitTokensByLanguage(group);
      myanmarCount += myanmar.length;
      englishCount += english.length;

      if (myanmar.length > 0) {
        results.push(
          await sendToTokens(accessToken, myanmar, {
            title:
              process.env['DAILY_REMINDER_TITLE_MY'] ||
              'Kyat Wise သတိပေးချက်',
            body: streak
              ? `${toMyanmarDigits(streak)} ရက် ဆက်တိုက် မှတ်ထားပြီးပါပြီ။ ဆက်ဖြစ်နေအောင် ဒီနေ့စာရင်းလည်း ထည့်လိုက်ပါ။`
              : process.env['DAILY_REMINDER_BODY_MY'] ||
                'ဒီနေ့ အသုံးစရိတ်ထည့်ဖို့ မမေ့ပါနဲ့။',
            link:
              process.env['DAILY_REMINDER_LINK_MY'] ||
              sharedLink,
            type: 'daily_expense_reminder',
          }),
        );
      }

      if (english.length > 0) {
        results.push(
          await sendToTokens(accessToken, english, {
            title:
              process.env['DAILY_REMINDER_TITLE_EN'] ||
              'Kyat Wise reminder',
            body: streak
              ? `Keep your ${streak}-day streak: add today's spending.`
              : process.env['DAILY_REMINDER_BODY_EN'] ||
                'Do not forget to add today\'s expenses.',
            link:
              process.env['DAILY_REMINDER_LINK_EN'] ||
              sharedLink,
            type: 'daily_expense_reminder',
          }),
        );
      }
    }

    const result = results.reduce(
      (total, current) => ({
        sent: total.sent + current.sent,
        failed: total.failed + current.failed,
        errors: [...total.errors, ...current.errors],
      }),
      { sent: 0, failed: 0, errors: [] as string[] },
    );

    return response.status(200).json({
      message: 'Daily reminders sent',
      sent: result.sent,
      failed: result.failed,
      skippedAlreadyLogged: skipped,
      languages: {
        my: myanmarCount,
        en: englishCount,
      },
      errors: result.errors.slice(0, 5),
    });
  } catch (error: any) {
    console.error('Daily reminder send failed:', error);
    return response.status(500).json({
      error: 'Failed to send daily reminders',
      details: error?.message || 'Unknown error',
    });
  }
}
