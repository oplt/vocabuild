type Point = { day: string; value: number }

export function LineChart({ data, height = 220, unit = '', label }: { data: Point[]; height?: number; unit?: string; label: string }) {
  if (data.length === 0) return null
  const width = 600
  const padX = 24
  const padTop = 16
  const padBottom = 32
  const values = data.map((d) => d.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const range = max - min || 1
  const x = (i: number) =>
    data.length === 1 ? width / 2 : padX + (i * (width - padX * 2)) / (data.length - 1)
  const y = (v: number) => padTop + (1 - (v - min) / range) * (height - padTop - padBottom)
  const line = data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(d.value)}`).join(' ')
  const area = `${line} L${x(data.length - 1)},${height - padBottom} L${x(0)},${height - padBottom} Z`

  return (
    <figure>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={label}>
        {[0.25, 0.5, 0.75, 1].map((t) => (
          <line
            key={t}
            x1={padX}
            x2={width - padX}
            y1={padTop + t * (height - padTop - padBottom)}
            y2={padTop + t * (height - padTop - padBottom)}
            stroke="var(--border)"
          />
        ))}
        <path d={area} fill="var(--primary)" fillOpacity="0.08" />
        <path d={line} fill="none" stroke="var(--primary)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        {data.map((d, i) => (
          <g key={d.day}>
            <circle cx={x(i)} cy={y(d.value)} r="3.5" fill="var(--background)" stroke="var(--primary)" strokeWidth="2">
              <title>{`${d.day}: ${d.value}${unit}`}</title>
            </circle>
            <text x={x(i)} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[13px]">
              {d.day}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  )
}

export function BarChart({ data, height = 180, label, highlightFirst = false }: { data: Point[]; height?: number; label: string; highlightFirst?: boolean }) {
  if (data.length === 0) return null
  const width = 600
  const padBottom = 28
  const max = Math.max(1, ...data.map((d) => d.value))
  const slot = width / data.length
  const barW = slot * 0.5

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={label}>
      {data.map((d, i) => {
        const h = (d.value / max) * (height - padBottom - 20)
        const bx = i * slot + (slot - barW) / 2
        const by = height - padBottom - h
        return (
          <g key={d.day}>
            <rect
              x={bx}
              y={by}
              width={barW}
              height={h}
              rx="4"
              fill={highlightFirst && i === 0 ? 'var(--primary)' : 'var(--new)'}
              fillOpacity={highlightFirst && i === 0 ? 1 : 0.45}
            />
            <text x={bx + barW / 2} y={by - 6} textAnchor="middle" className="fill-foreground font-mono text-[12px]">
              {d.value}
            </text>
            <text x={bx + barW / 2} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[13px]">
              {d.day}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
