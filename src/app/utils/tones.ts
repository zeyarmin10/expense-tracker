/**
 * Hues for .kw-tone (see styles.css). One number per meaning, so a wallet,
 * a brand or a status has the same colour on every screen and in both themes.
 */
export const TONES = {
  accent: 215,
  income: 155,
  expense: 38,
  danger: 0,
  streak: 24,
  goal: 160,
} as const;

/** Wallet types, used when the name isn't a known brand. */
export const WALLET_TYPE_TONES: Record<string, number> = {
  cash: 150,
  mobile: 200,
  bank: 265,
  other: 30,
};

/**
 * Myanmar wallets and banks, close to each app's own colour. Matched on the
 * wallet name, so a renamed "KBZPay (shop)" keeps its blue.
 */
const BRAND_TONES: [RegExp, number][] = [
  [/kbz/i, 214],
  [/wave/i, 48],
  [/aya/i, 356],
  [/\bcb\b|^cb/i, 228],
  [/uab/i, 148],
  [/mytel/i, 22],
  [/yoma/i, 12],
  [/onepay|one pay/i, 280],
  [/agd/i, 185],
  [/mab|apex/i, 340],
];

export function brandTone(name?: string | null): number | null {
  if (!name) return null;
  const hit = BRAND_TONES.find(([re]) => re.test(name));
  return hit ? hit[1] : null;
}

export function walletTone(wallet?: { type?: string; name?: string | null } | null): number {
  return brandTone(wallet?.name) ?? WALLET_TYPE_TONES[wallet?.type || 'other'] ?? WALLET_TYPE_TONES['other'];
}

/** Hues for names. No reds: a red name reads as an error or a debt gone bad. */
const NAME_TONES = [200, 150, 265, 32, 185, 300, 48, 230, 120, 280];

/** A steady hue for a free-text name (a person in Debts). */
export function nameTone(name?: string | null): number {
  if (!name) return TONES.accent;
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) & 0x7fffffff;
  return NAME_TONES[h % NAME_TONES.length];
}
