import Link from "next/link";

export function Pagination({
  page,
  totalPages,
  hrefForPage,
  jumpPath,
  jumpParams,
  ariaLabel
}: {
  page: number;
  totalPages: number;
  hrefForPage: (page: number) => string;
  jumpPath: string;
  jumpParams?: Record<string, string | null | undefined>;
  ariaLabel: string;
}) {
  if (totalPages <= 1) {
    return null;
  }

  return (
    <nav className="pagination" aria-label={ariaLabel}>
      <div className="pagination-pages">
        <PageLink
          disabled={page <= 1}
          href={hrefForPage(1)}
          label="首页"
        />
        <PageLink
          disabled={page <= 1}
          href={hrefForPage(page - 1)}
          label="上一页"
        />
        <span className="pagination-status" aria-live="polite">
          第 {page} / {totalPages} 页
        </span>
        <PageLink
          disabled={page >= totalPages}
          href={hrefForPage(page + 1)}
          label="下一页"
        />
        <PageLink
          disabled={page >= totalPages}
          href={hrefForPage(totalPages)}
          label="最后一页"
        />
      </div>
      <form className="pagination-jump" action={jumpPath} method="get">
        {Object.entries(jumpParams ?? {}).map(([name, value]) =>
          value ? <input key={name} type="hidden" name={name} value={value} /> : null
        )}
        <label>
          跳至
          <input
            type="number"
            name="page"
            min={1}
            max={totalPages}
            defaultValue={page}
            inputMode="numeric"
            aria-label={`跳转到${ariaLabel}页码`}
          />
          页
        </label>
        <button className="button-secondary" type="submit">
          跳转
        </button>
      </form>
    </nav>
  );
}

function PageLink({
  disabled,
  href,
  label
}: {
  disabled: boolean;
  href: string;
  label: string;
}) {
  if (disabled) {
    return (
      <span className="button-secondary disabled" aria-disabled="true">
        {label}
      </span>
    );
  }
  return (
    <Link className="button-secondary" href={href}>
      {label}
    </Link>
  );
}
