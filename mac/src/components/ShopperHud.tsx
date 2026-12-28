import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  ShieldCheck,
  ShoppingCart,
  X,
} from 'lucide-react';
import { resolveBackendUrl } from '../core/apiBase';
import { subscribeSseEvent } from '../core/EventBus';

export interface ShopperOption {
  title: string;
  price: string;
  url: string;
  site: 'amazon' | 'flipkart';
}

interface ShopperUpdatePayload {
  event?: string;
  ok?: boolean;
  status?: string;
  pauseKind?: string;
  site?: string;
  query?: string;
  url?: string;
  results?: ShopperOption[];
  variantKind?: string;
  variantOptions?: string[];
  cartCountBefore?: number | null;
  cartCountAfter?: number | null;
  cartCountIncreased?: boolean;
  addedBannerVisible?: boolean;
  screenshotUrl?: string | null;
  hudMessage?: string;
  error?: string;
  pendingConfirmation?: {
    url: string;
    title?: string;
    price?: string;
    site?: string;
  };
}

export function ShopperHud() {
  const [data, setData] = useState<ShopperUpdatePayload | null>(null);
  const [selected, setSelected] = useState<ShopperOption | null>(null);
  const [chosenVariant, setChosenVariant] = useState('');
  const [busy, setBusy] = useState(false);

  const hydrateLatest = useCallback(async () => {
    try {
      const res = await fetch('/api/macos/shopper/status');
      const json = (await res.json()) as { lastState?: ShopperUpdatePayload | null };
      if (json.lastState) {
        setData(json.lastState);
        if (json.lastState.status === 'awaiting_confirmation' && json.lastState.pendingConfirmation) {
          setSelected({
            title: json.lastState.pendingConfirmation.title || 'Selected product',
            price: json.lastState.pendingConfirmation.price || '',
            url: json.lastState.pendingConfirmation.url,
            site: json.lastState.pendingConfirmation.site === 'flipkart' ? 'flipkart' : 'amazon',
          });
        }
      }
    } catch {
      // ignore transient status poll
    }
  }, []);

  useEffect(() => {
    void hydrateLatest();
    const unsub = subscribeSseEvent('shopper_update', (raw) => {
      try {
        const parsed = JSON.parse(String(raw.data)) as ShopperUpdatePayload;
        setData(parsed);
        if (parsed.status === 'awaiting_confirmation' && parsed.pendingConfirmation) {
          setSelected({
            title: parsed.pendingConfirmation.title || 'Selected product',
            price: parsed.pendingConfirmation.price || '',
            url: parsed.pendingConfirmation.url,
            site: parsed.pendingConfirmation.site === 'flipkart' ? 'flipkart' : 'amazon',
          });
        } else if (parsed.status === 'added_to_cart' || parsed.status === 'staged_options') {
          setSelected(null);
          setChosenVariant('');
        }
      } catch {
        // ignore malformed event
      }
    });
    return () => {
      unsub();
    };
  }, [hydrateLatest]);

  const confirmAdd = useCallback(
    async (url: string, variant?: string, title?: string, price?: string) => {
      setBusy(true);
      try {
        const res = await fetch('/api/macos/shopper/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url,
            confirmed: true,
            variant: variant || undefined,
            title,
            price,
          }),
        });
        const json = (await res.json()) as ShopperUpdatePayload;
        setData(json);
        if (json.status === 'added_to_cart') {
          setSelected(null);
          setChosenVariant('');
        }
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const retrySearch = useCallback(async () => {
    if (!data?.query) return;
    setBusy(true);
    try {
      const res = await fetch('/api/macos/shopper/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          site: data.site || 'amazon',
          query: data.query,
          max_results: 3,
        }),
      });
      const json = (await res.json()) as ShopperUpdatePayload;
      setData(json);
    } finally {
      setBusy(false);
    }
  }, [data]);

  if (!data) return null;

  const showOptions =
    data.status === 'staged_options' && Array.isArray(data.results) && data.results.length > 0;
  const showPaused = data.status === 'paused_user_action';
  const showVariant = data.status === 'awaiting_variant_selection';
  const showAdded = data.status === 'added_to_cart';
  const showConfirmCard = Boolean(selected) && !showAdded && !showPaused && !showVariant;

  return (
    <aside
      aria-label="Myraa shopping cart assistant"
      data-testid="myraa-shopper-hud"
      className="fixed bottom-24 right-4 z-30 flex max-h-[68dvh] w-[min(92vw,370px)] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0C101B]/95 shadow-[0_20px_64px_rgba(0,0,0,0.78)] backdrop-blur-2xl animate-myraa-enter"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <ShoppingCart className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-white">
            {data.site ? `${data.site === 'flipkart' ? 'Flipkart' : 'Amazon'} Cart` : 'Shopping Cart'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            setData(null);
            setSelected(null);
          }}
          aria-label="Close shopping panel"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {showConfirmCard && selected && (
          <div className="space-y-3 rounded-xl border border-amber-300/25 bg-amber-400/[0.08] p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Confirm Add to Cart (never Buy Now)</span>
            </div>
            <p className="font-medium text-white leading-snug">{selected.title}</p>
            {selected.price && <p className="text-teal-200 font-semibold">{selected.price}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirmAdd(selected.url, undefined, selected.title, selected.price)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-400/90 px-3 py-2 text-xs font-semibold text-[#061116] hover:bg-teal-300 cursor-pointer disabled:opacity-60"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Add to Cart</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setSelected(null)}
                className="rounded-xl border border-white/15 px-3 py-2 text-xs text-white/75 hover:bg-white/10 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {showOptions && (
          <div className="space-y-2.5">
            <p className="text-[11px] text-white/60">
              Top {data.results!.length} results for &ldquo;{data.query}&rdquo; — pick one to confirm:
            </p>
            {data.results!.map((item, idx) => (
              <div
                key={`${item.url}_${idx}`}
                className="rounded-xl border border-white/10 bg-white/[0.04] p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="line-clamp-2 text-xs font-medium text-white leading-snug">
                    {idx + 1}. {item.title}
                  </p>
                  <span className="shrink-0 font-semibold text-teal-200">{item.price}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setSelected(item)}
                    className="flex-1 rounded-lg bg-white/12 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-teal-400/25 cursor-pointer"
                  >
                    Stage Add to Cart
                  </button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open product page"
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-white/60 hover:text-white"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}

        {showVariant && (
          <div className="space-y-2.5 rounded-xl border border-amber-300/25 bg-amber-400/[0.08] p-3">
            <p className="font-semibold text-amber-200">
              {data.hudMessage || 'Select size/variant before adding to cart'}
            </p>
            {Array.isArray(data.variantOptions) && data.variantOptions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {data.variantOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setChosenVariant(opt)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                      chosenVariant === opt
                        ? 'border-teal-300 bg-teal-400/25 text-white'
                        : 'border-white/15 bg-white/5 text-white/75'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            ) : (
              <input
                type="text"
                value={chosenVariant}
                onChange={(e) => setChosenVariant(e.target.value)}
                placeholder="Enter size/variant (e.g. M, L, UK 9)"
                className="w-full rounded-lg border border-white/15 bg-black/35 px-2.5 py-1.5 text-xs text-white outline-none"
              />
            )}
            <button
              type="button"
              disabled={busy || !chosenVariant.trim() || !data.url}
              onClick={() => data.url && void confirmAdd(data.url, chosenVariant.trim())}
              className="w-full rounded-xl bg-teal-400/90 px-3 py-2 text-xs font-semibold text-[#061116] hover:bg-teal-300 cursor-pointer disabled:opacity-50"
            >
              Confirm Variant &amp; Add to Cart
            </button>
          </div>
        )}

        {showPaused && (
          <div className="space-y-2.5 rounded-xl border border-amber-300/30 bg-amber-400/10 p-3">
            <div className="flex items-center gap-2 font-semibold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{data.hudMessage || 'Action required in browser window'}</span>
            </div>
            <p className="text-[11px] text-white/80 leading-relaxed">{data.error}</p>
            {data.query && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void retrySearch()}
                className="w-full rounded-lg border border-amber-300/35 bg-amber-300/20 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-300/30 cursor-pointer"
              >
                Done — Retry Search
              </button>
            )}
          </div>
        )}

        {showAdded && (
          <div className="space-y-2 rounded-xl border border-teal-300/25 bg-teal-400/10 p-3">
            <div className="flex items-center gap-2 font-semibold text-teal-100">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />
              <span>Added to Cart</span>
            </div>
            <p className="text-[11px] text-white/80">
              {data.cartCountBefore != null && data.cartCountAfter != null
                ? `Cart count: ${data.cartCountBefore} → ${data.cartCountAfter}`
                : data.addedBannerVisible
                  ? 'Confirmed on product page.'
                  : 'Action completed — review screenshot preview below.'}
            </p>
          </div>
        )}

        {!showOptions && !showPaused && !showVariant && !showAdded && data.error && (
          <p className="rounded-xl border border-rose-300/25 bg-rose-500/10 p-3 text-[11px] text-rose-100">
            {data.error}
          </p>
        )}

        {data.screenshotUrl && (
          <a href={data.screenshotUrl} target="_blank" rel="noopener noreferrer" className="block">
            <img
              src={resolveBackendUrl(data.screenshotUrl)}
              alt="Shopper browser preview"
              className="w-full rounded-xl border border-white/10 object-cover"
            />
          </a>
        )}
      </div>
    </aside>
  );
}
