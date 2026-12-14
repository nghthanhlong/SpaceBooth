export function Tabs({ label, options, value, onChange, disabled }) {
  return (
    <nav className="tabs" aria-label={label} data-cv-selectable>
      {options.map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={id === value}
          disabled={disabled} onClick={() => onChange(id)}>{label}</button>
      ))}
    </nav>
  );
}

export function Pagination({ label, page, count, onChange, disabled }) {
  return (
    <nav className="pagination" aria-label={label} data-cv-selectable>
      <button type="button" onClick={() => onChange(page - 1)}
        disabled={disabled || page === 0}>Trang trước</button>
      <span role="status">Trang {page + 1}/{count}</span>
      <button type="button" onClick={() => onChange(page + 1)}
        disabled={disabled || page + 1 >= count}>Trang sau</button>
    </nav>
  );
}

export function PhotoNavigation({ index, count, onChange, disabled, wrap = false, children }) {
  return (
    <div className={wrap ? "viewer" : "photo-nav"} data-cv-selectable>
      <button type="button" disabled={disabled || count < 2 || (!wrap && index === 0)}
        onClick={() => onChange((index + count - 1) % count)}>← Ảnh trước</button>
      {children ?? <strong aria-live="polite">Ảnh {index + 1}/{count}</strong>}
      <button type="button" disabled={disabled || count < 2 || (!wrap && index === count - 1)}
        onClick={() => onChange((index + 1) % count)}>Ảnh sau →</button>
    </div>
  );
}
