import { Database, Film, Search, Tv } from "lucide-react";

export function SearchStart() {
  return (
    <section className="search-start" aria-labelledby="search-start-title">
      <div className="search-start-orb" aria-hidden="true">
        <span className="search-start-icon">
          <Search size={30} strokeWidth={1.7} />
        </span>
      </div>
      <p>请使用顶部搜索框搜索。</p>
    </section>
  );
}
