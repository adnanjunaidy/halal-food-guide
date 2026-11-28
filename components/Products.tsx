"use client";

import { useState } from "react";
import type { ProductDTO } from "@/lib/types";

export default function Products({ country }: { country: string | null }) {
  const [q, setQ] = useState("");
  const [local, setLocal] = useState(false);
  const inCountry = local && country ? country : null;
  const [products, setProducts] = useState<ProductDTO[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/products?q=${encodeURIComponent(q)}${inCountry ? `&country=${encodeURIComponent(inCountry)}` : ""}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Product search failed");
      setProducts(json.products);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Product search failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="products">
      <form className="product-form" onSubmit={search}>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search halal-labelled products, e.g. chicken nuggets"
          aria-label="Product search"
        />
        {country && (
          <label className="check">
            <input type="checkbox" checked={local} onChange={(e) => setLocal(e.target.checked)} />
            Sold in {country}
          </label>
        )}
        <button className="primary" disabled={loading || q.trim().length < 2}>
          {loading ? "Searching…" : "Search"}
        </button>
      </form>

      <p className="hint">
        Results come from Open Food Facts, limited to products carrying a halal label. The data is crowd-sourced, so
        check the packaging before you buy.
      </p>

      {error && <p className="error">{error}</p>}
      {products && products.length === 0 && !error && (
        <p className="empty">No halal-labelled products match that search{inCountry ? ` in ${inCountry}` : ""}.</p>
      )}

      <div className="product-grid">
        {products?.map((p) => (
          <a key={p.code} className="product" href={p.url} target="_blank" rel="noreferrer noopener">
            {p.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.image} alt="" loading="lazy" />
            ) : (
              <div className="no-image" aria-hidden>
                No photo
              </div>
            )}
            <div className="product-body">
              <h3>{p.name}</h3>
              <p className="meta">{[p.brand, p.quantity].filter(Boolean).join(" · ") || "Brand not listed"}</p>
              <p className={p.certifier ? "cert" : "cert cert-none"}>
                {p.certifier ? `Certifier: ${p.certifier}` : "Certifier not listed"}
              </p>
              {p.stores && <p className="meta">Stores: {p.stores}</p>}
              {p.countries && <p className="meta">Sold in: {p.countries}</p>}
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
