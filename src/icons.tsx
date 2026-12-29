const P: Record<string, string> = {
  '🏠': 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6',
  '🧱': 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  '🛒': 'M3 4h2l2 11h11l2-8H6M9 20h.1M17 20h.1',
  '📦': 'M12 3l8 4v10l-8 4-8-4V7zM4 7l8 4 8-4M12 11v10',
  '📊': 'M4 20h16M7 17v-5M12 17V6M17 17v-8',
  '🏬': 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-6h4v6',
  '🏪': 'M4 10v10h16V10M3 10l2-6h14l2 6zM10 20v-6h4v6',
  '🎁': 'M4 11v9h16v-9M3 7h18v4H3zM12 7v13M12 7C7 7 7 3 9.5 3S12 7 12 7s0-4 2.500-4S17 7 12 7',
  '🚚': 'M2 6h12v10H2zM14 10h4l3 3v3h-7M6 19h.1M17 19h.1',
  '💳': 'M3 6h18v12H3zM3 10h18M7 15h4',
  '🧾': 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  '⚙️': 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
}
export function Icon({ e }: { e: string }) {
  return (
    <svg className="ui-ic" viewBox="0 0 24 24" aria-hidden="true"><path d={P[e] || P['📦']} /></svg>
  )
}
