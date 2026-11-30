// Todoist color names -> hex (https://developer.todoist.com/api/v1/colors).
const COLORS: Record<string, string> = {
  berry_red: '#B8255F', red: '#DC4C3E', orange: '#C77100', yellow: '#B29104', olive_green: '#949C31',
  lime_green: '#65A33A', green: '#369307', mint_green: '#42A393', teal: '#148FAD', sky_blue: '#319DC0',
  light_blue: '#6988A4', blue: '#4180FF', grape: '#692EC2', violet: '#CA3FEE', lavender: '#A4698C',
  magenta: '#E05095', salmon: '#C9766F', charcoal: '#808080', grey: '#999999', taupe: '#8F7A69',
};

/** Unknown names fall back to charcoal, as the docs recommend. */
export function colorHex(name: string | null | undefined): string {
  return (name && COLORS[name]) || COLORS.charcoal;
}

/** Mixes a hex colour towards white (amount 0..1). Keeps Todoist's darker label colours readable in dark mode. */
export function lighten(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}
