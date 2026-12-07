"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Store,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  Printer,
  CheckCircle2,
  AlertCircle,
  Search,
  PackagePlus,
  Edit3,
  Power,
  Calendar,
  ArrowLeft,
  X,
  RotateCcw,
  Receipt,
  Package,
  Wallet,
  Save,
} from "lucide-react";
import {
  SHOP_PRODUCT_UNITS,
  roundShopMoney,
  type ShopProduct,
  type ShopSale,
} from "@/lib/shop-pos";
import {
  createShopProduct,
  updateShopProduct,
  restockShopProduct,
  recordShopSale,
  voidShopSale,
  getShopPosData,
  saveShopPosSettings,
  type ShopPosWorkspaceData,
} from "@/app/actions/shop-pos";
import { toBanglaNumber, formatCurrencyBangla } from "@/lib/numberToBangla";

interface CartLine {
  productId: string;
  qty: number;
}

const PAYMENT_METHODS = [
  { value: "Cash", label: "নগদ (Cash)" },
  { value: "bKash", label: "বিকাশ (bKash)" },
  { value: "Nagad", label: "নগদ (Nagad)" },
  { value: "Bank", label: "ব্যাংক" },
];

export default function ShopPosClient({
  initialData,
}: {
  initialData: ShopPosWorkspaceData;
}) {
  const [products, setProducts] = useState<ShopProduct[]>(initialData.products || []);
  const [sales, setSales] = useState<ShopSale[]>(initialData.sales || []);
  const [madrasaName] = useState<string>(initialData.madrasaName);
  const [todayDate] = useState<string>(initialData.todayDate);

  // Shop sale destination fund setting
  const [availableFunds] = useState<Array<{ id: string; name: string }>>(
    initialData.funds && initialData.funds.length > 0
      ? initialData.funds
      : [{ id: "fund-general", name: "সাধারণ ফান্ড" }]
  );
  const [selectedFundId, setSelectedFundId] = useState<string>(
    initialData.incomeFundId || ""
  );
  const [savedFundName, setSavedFundName] = useState<string>(
    initialData.resolvedFundName || "সাধারণ ফান্ড"
  );
  const [savingFund, setSavingFund] = useState(false);
  const [fundFeedback, setFundFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const handleSaveFundSetting = async () => {
    setFundFeedback(null);
    setSavingFund(true);
    try {
      const nextFundId = selectedFundId.trim() || null;
      const res = await saveShopPosSettings({ income_fund_id: nextFundId });
      if (res?.error) {
        setFundFeedback({ type: "error", text: res.error });
        return;
      }
      const nextName = res?.fund_name || "সাধারণ ফান্ড";
      setSavedFundName(nextName);
      setFundFeedback({
        type: "success",
        text: `বিক্রির আয়ের ফান্ড সংরক্ষিত হয়েছে: ${nextName}`,
      });
    } catch {
      setFundFeedback({
        type: "error",
        text: "ফান্ড সেটিংস সংরক্ষণ করা যায়নি।",
      });
    } finally {
      setSavingFund(false);
    }
  };

  // Navigation tab
  const [activeTab, setActiveTab] = useState<"pos" | "products">("pos");

  // Search & Date filter
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDate, setSelectedDate] = useState<string>(initialData.todayDate);

  // Cart state
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<string>("Cash");

  // Feedback banner
  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Modals (all in-app; no native confirm/prompt)
  const [showSaleConfirm, setShowSaleConfirm] = useState(false);
  const [submittingSale, setSubmittingSale] = useState(false);
  const [printableSale, setPrintableSale] = useState<ShopSale | null>(null);

  // Void modal
  const [voidTarget, setVoidTarget] = useState<ShopSale | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voiding, setVoiding] = useState(false);

  // Product create/edit modal
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ShopProduct | null>(null);
  const [prodName, setProdName] = useState("");
  const [prodUnit, setProdUnit] = useState<string>("টি");
  const [prodPrice, setProdPrice] = useState("");
  const [prodStock, setProdStock] = useState("0");
  const [savingProduct, setSavingProduct] = useState(false);

  // Restock modal
  const [restockTarget, setRestockTarget] = useState<ShopProduct | null>(null);
  const [restockQty, setRestockQty] = useState("10");
  const [restocking, setRestocking] = useState(false);

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const activeProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (!p.is_active) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) || p.unit.toLowerCase().includes(q)
      );
    });
  }, [products, searchQuery]);

  const cartDetails = useMemo(() => {
    const lines = cart
      .map((item) => {
        const product = productById.get(item.productId);
        if (!product) return null;
        const lineTotal = roundShopMoney(product.sale_price * item.qty);
        return {
          product,
          qty: item.qty,
          lineTotal,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const total = roundShopMoney(
      lines.reduce((sum, l) => sum + l.lineTotal, 0)
    );
    const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
    return { lines, total, totalQty };
  }, [cart, productById]);

  const filteredSales = useMemo(
    () => sales.filter((s) => s.date === selectedDate),
    [sales, selectedDate]
  );

  const selectedDateTotal = useMemo(
    () =>
      roundShopMoney(
        filteredSales
          .filter((s) => !s.voided)
          .reduce((sum, s) => sum + s.total, 0)
      ),
    [filteredSales]
  );

  const todaySummary = useMemo(() => {
    const todayActive = sales.filter((s) => s.date === todayDate && !s.voided);
    return {
      count: todayActive.length,
      total: roundShopMoney(
        todayActive.reduce((sum, s) => sum + s.total, 0)
      ),
    };
  }, [sales, todayDate]);

  async function refreshFromServer() {
    const fresh = await getShopPosData();
    setProducts(fresh.products || []);
    setSales(fresh.sales || []);
  }

  function addToCart(product: ShopProduct) {
    if (!product.is_active || product.stock_qty <= 0) return;
    setToast(null);
    setCart((prev) => {
      const existing = prev.find((c) => c.productId === product.id);
      if (existing) {
        if (existing.qty >= product.stock_qty) {
          setToast({
            type: "error",
            text: `‘${product.name}’ পণ্যের সর্বোচ্চ স্টক (${toBanglaNumber(product.stock_qty)} ${product.unit}) কার্টে যোগ করা হয়েছে।`,
          });
          return prev;
        }
        return prev.map((c) =>
          c.productId === product.id ? { ...c, qty: c.qty + 1 } : c
        );
      }
      return [...prev, { productId: product.id, qty: 1 }];
    });
  }

  function updateCartQty(productId: string, nextQty: number) {
    const product = productById.get(productId);
    if (!product) return;
    if (nextQty <= 0) {
      setCart((prev) => prev.filter((c) => c.productId !== productId));
      return;
    }
    if (nextQty > product.stock_qty) {
      setToast({
        type: "error",
        text: `‘${product.name}’ পণ্যের পর্যাপ্ত স্টক নেই (মজুদ: ${toBanglaNumber(product.stock_qty)} ${product.unit})।`,
      });
      return;
    }
    setCart((prev) =>
      prev.map((c) =>
        c.productId === productId ? { ...c, qty: nextQty } : c
      )
    );
  }

  function removeFromCart(productId: string) {
    setCart((prev) => prev.filter((c) => c.productId !== productId));
  }

  async function handleConfirmSale() {
    if (cartDetails.lines.length === 0) return;
    setSubmittingSale(true);
    setToast(null);
    try {
      const res = await recordShopSale({
        lines: cartDetails.lines.map((l) => ({
          product_id: l.product.id,
          qty: l.qty,
        })),
        paymentMethod,
      });

      if (res.error || !res.sale) {
        setToast({
          type: "error",
          text: res.error || "বিক্রয় সংরক্ষণ ব্যর্থ হয়েছে।",
        });
        setShowSaleConfirm(false);
        return;
      }

      setShowSaleConfirm(false);
      setCart([]);
      setPrintableSale(res.sale);
      setSelectedDate(res.sale.date || todayDate);
      setToast({
        type: "success",
        text: `বিক্রয় সম্পন্ন হয়েছে! রসিদ নং: ${res.sale.receipt_no} — মোট ${formatCurrencyBangla(res.sale.total)}`,
      });
      await refreshFromServer();
    } finally {
      setSubmittingSale(false);
    }
  }

  async function handleVoidSale() {
    if (!voidTarget) return;
    const reason = voidReason.trim();
    if (!reason) {
      setToast({ type: "error", text: "বাতিলের কারণ উল্লেখ করুন।" });
      return;
    }
    setVoiding(true);
    setToast(null);
    try {
      const res = await voidShopSale(voidTarget.id, reason);
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setVoidTarget(null);
      setVoidReason("");
      setToast({
        type: "success",
        text: `রসিদ ${voidTarget.receipt_no} বাতিল করা হয়েছে এবং পণ্যের স্টক ফেরত দেওয়া হয়েছে।`,
      });
      await refreshFromServer();
    } finally {
      setVoiding(false);
    }
  }

  function openCreateProductModal() {
    setEditingProduct(null);
    setProdName("");
    setProdUnit("টি");
    setProdPrice("");
    setProdStock("10");
    setShowProductModal(true);
  }

  function openEditProductModal(p: ShopProduct) {
    setEditingProduct(p);
    setProdName(p.name);
    setProdUnit(p.unit);
    setProdPrice(String(p.sale_price));
    setProdStock(String(p.stock_qty));
    setShowProductModal(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    setSavingProduct(true);
    setToast(null);
    try {
      if (editingProduct) {
        const res = await updateShopProduct(editingProduct.id, {
          name: prodName,
          unit: prodUnit,
          sale_price: Number(prodPrice),
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setToast({
          type: "success",
          text: `‘${prodName.trim()}’ পণ্যটি আপডেট করা হয়েছে।`,
        });
      } else {
        const res = await createShopProduct({
          name: prodName,
          unit: prodUnit,
          sale_price: Number(prodPrice),
          stock_qty: Number(prodStock || 0),
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setToast({
          type: "success",
          text: `নতুন পণ্য ‘${prodName.trim()}’ যোগ করা হয়েছে।`,
        });
      }
      setShowProductModal(false);
      await refreshFromServer();
    } finally {
      setSavingProduct(false);
    }
  }

  async function handleToggleProductActive(p: ShopProduct) {
    setToast(null);
    const res = await updateShopProduct(p.id, { is_active: !p.is_active });
    if (res.error) {
      setToast({ type: "error", text: res.error });
      return;
    }
    setToast({
      type: "success",
      text: `‘${p.name}’ এখন ${!p.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"} করা হয়েছে।`,
    });
    await refreshFromServer();
  }

  async function handleRestock(e: React.FormEvent) {
    e.preventDefault();
    if (!restockTarget) return;
    setRestocking(true);
    setToast(null);
    try {
      const qty = Math.floor(Number(restockQty));
      const res = await restockShopProduct(restockTarget.id, qty);
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setToast({
        type: "success",
        text: `‘${restockTarget.name}’ পণ্যে +${toBanglaNumber(qty)} ${restockTarget.unit} স্টক যোগ হয়েছে।`,
      });
      setRestockTarget(null);
      await refreshFromServer();
    } finally {
      setRestocking(false);
    }
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Print-only receipt block */}
      {printableSale && (
        <div className="hidden print:block p-6 max-w-md mx-auto text-black bg-white">
          <div className="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
            <h2 className="text-lg font-bold">{madrasaName}</h2>
            <p className="text-xs">দোকান / ক্যান্টিন বিক্রয় রসিদ</p>
            <p className="text-xs mt-1">
              রসিদ নং: <span className="font-mono font-bold">{printableSale.receipt_no}</span>
            </p>
            <p className="text-xs">তারিখ: {printableSale.date}</p>
          </div>
          <table className="w-full text-xs mb-3">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left py-1">পণ্য</th>
                <th className="text-center py-1">সংখ্যা</th>
                <th className="text-right py-1">দর</th>
                <th className="text-right py-1">মোট</th>
              </tr>
            </thead>
            <tbody>
              {printableSale.lines.map((l, idx) => (
                <tr key={idx} className="border-b border-dotted border-slate-200">
                  <td className="py-1">{l.name}</td>
                  <td className="text-center py-1">{toBanglaNumber(l.qty)}</td>
                  <td className="text-right py-1">{toBanglaNumber(l.unit_price)}</td>
                  <td className="text-right py-1 font-semibold">
                    {toBanglaNumber(l.line_total)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-between font-bold text-sm border-t border-dashed border-slate-400 pt-2">
            <span>সর্বমোট</span>
            <span>{formatCurrencyBangla(printableSale.total)}</span>
          </div>
          {printableSale.voided && (
            <p className="mt-2 text-center text-xs font-bold text-red-600">
              [বাতিলকৃত রসিদ — কারণ: {printableSale.voided.reason}]
            </p>
          )}
          <p className="text-center text-[11px] mt-4 text-slate-600">
            জাযাকাল্লাহু খাইরান — {printableSale.fund_name || savedFundName}ে জমা হয়েছে
          </p>
        </div>
      )}

      {/* Main screen UI (hidden during print) */}
      <div className="print:hidden space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Link
                href="/dashboard/inventory"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>ইনভেন্টরি ও সম্পত্তি</span>
              </Link>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Store className="w-7 h-7 text-emerald-600" />
              <span>দোকান / ক্যান্টিন (POS)</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-500">
              দৈনিক বিক্রয়, রসিদ প্রিন্ট ও স্টক ব্যবস্থাপনা — বিক্রয়ের টাকা সরাসরি{" "}
              <strong className="text-slate-700">{savedFundName}</strong> ও লেজার (৪২২০) খাতে জমা হয়
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openCreateProductModal}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ নতুন পণ্য যোগ</span>
            </button>
          </div>
        </div>

        {/* In-page Shop Sale Destination Fund Setting */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs sm:text-sm font-bold text-slate-800">
                বিক্রির টাকা যে ফান্ডে জমা হবে
              </p>
              <p className="text-[11px] text-slate-500">
                বর্তমান নির্ধারিত ফান্ড: <strong className="text-emerald-700">{savedFundName}</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedFundId}
              onChange={(e) => {
                setSelectedFundId(e.target.value);
                setFundFeedback(null);
              }}
              aria-label="বিক্রির টাকা যে ফান্ডে জমা হবে"
              className="px-3 py-2 border border-slate-200 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 min-w-[200px]"
            >
              <option value="">সাধারণ ফান্ড (ডিফল্ট)</option>
              {availableFunds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={savingFund}
              onClick={handleSaveFundSetting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingFund ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}</span>
            </button>
          </div>
        </div>

        {fundFeedback && (
          <div
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold ${
              fundFeedback.type === "success"
                ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                : "bg-rose-50 text-rose-800 border border-rose-200"
            }`}
          >
            {fundFeedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{fundFeedback.text}</span>
          </div>
        )}

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">আজকের মোট বিক্রয়</p>
            <p className="text-2xl font-bold text-emerald-700 mt-1">
              {formatCurrencyBangla(todaySummary.total)}
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              তারিখ: {todayDate} ({toBanglaNumber(todaySummary.count)}টি রসিদ)
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">সক্রিয় পণ্য</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">
              {toBanglaNumber(products.filter((p) => p.is_active).length)} টি
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              মোট তালিকাভুক্ত: {toBanglaNumber(products.length)} টি
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">স্টক শেষ / কম (≤৫)</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">
              {toBanglaNumber(
                products.filter((p) => p.is_active && p.stock_qty <= 5).length
              )}{" "}
              টি
            </p>
            <p className="text-xs text-slate-400 mt-0.5">রিস্টক প্রয়োজন হতে পারে</p>
          </div>
        </div>

        {/* Toast Banner */}
        {toast && (
          <div
            className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm font-medium ${
              toast.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="p-1 hover:bg-black/5 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Last Sale Receipt Banner */}
        {printableSale && (
          <div className="bg-emerald-50/80 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <Receipt className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-emerald-950">
                  সর্বশেষ বিক্রয় রসিদ: <span className="font-mono">{printableSale.receipt_no}</span>
                </p>
                <p className="text-xs text-emerald-700">
                  মোট {formatCurrencyBangla(printableSale.total)} ({toBanglaNumber(printableSale.lines.length)}টি পণ্য) — {printableSale.fund_name || savedFundName}-এ জমা হয়েছে
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>রসিদ প্রিন্ট করুন</span>
              </button>
              <button
                type="button"
                onClick={() => setPrintableSale(null)}
                className="p-2 text-emerald-700 hover:bg-emerald-100 rounded-xl"
                title="বন্ধ করুন"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Section Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveTab("pos")}
            className={`px-4 py-2.5 text-sm font-bold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "pos"
                ? "border-emerald-600 text-emerald-700"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
            <span>বিক্রয় কাউন্টার (POS)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("products")}
            className={`px-4 py-2.5 text-sm font-bold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "products"
                ? "border-emerald-600 text-emerald-700"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            <Package className="w-4 h-4" />
            <span>পণ্য ও স্টক ব্যবস্থাপনা ({toBanglaNumber(products.length)})</span>
          </button>
        </div>

        {/* TAB 1: POS Counter + Daily Sales History */}
        {activeTab === "pos" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Product List (2 cols) */}
              <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-slate-900">পণ্য তালিকা</h2>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="পণ্যের নাম খুঁজুন..."
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                {activeProducts.length === 0 ? (
                  <div className="text-center py-12 text-slate-400 space-y-2">
                    <Store className="w-10 h-10 mx-auto text-slate-300" />
                    <p className="text-sm font-medium text-slate-600">
                      কোনো সক্রিয় পণ্য পাওয়া যায়নি
                    </p>
                    <button
                      type="button"
                      onClick={openCreateProductModal}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>প্রথম পণ্য যোগ করুন</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {activeProducts.map((p) => {
                      const inCart =
                        cart.find((c) => c.productId === p.id)?.qty || 0;
                      const outOfStock = p.stock_qty <= 0;
                      return (
                        <div
                          key={p.id}
                          className={`rounded-xl border p-3 flex flex-col justify-between gap-2 transition ${
                            outOfStock
                              ? "border-slate-200 bg-slate-50 opacity-70"
                              : inCart > 0
                                ? "border-emerald-400 bg-emerald-50/40"
                                : "border-slate-200 hover:border-emerald-300 bg-white"
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-1">
                              <h3 className="text-sm font-bold text-slate-900 leading-snug">
                                {p.name}
                              </h3>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                                  outOfStock
                                    ? "bg-red-100 text-red-700"
                                    : p.stock_qty <= 5
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-slate-100 text-slate-600"
                                }`}
                              >
                                স্টক: {toBanglaNumber(p.stock_qty)} {p.unit}
                              </span>
                            </div>
                            <p className="text-base font-bold text-emerald-700 mt-1">
                              {formatCurrencyBangla(p.sale_price)}{" "}
                              <span className="text-xs font-normal text-slate-500">
                                / {p.unit}
                              </span>
                            </p>
                          </div>

                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => addToCart(p)}
                            className={`w-full py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition ${
                              outOfStock
                                ? "bg-slate-200 text-slate-500 cursor-not-allowed"
                                : "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                            }`}
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>
                              {outOfStock
                                ? "স্টক শেষ"
                                : inCart > 0
                                  ? `কার্টে আছে (${toBanglaNumber(inCart)})`
                                  : "কার্টে যোগ করুন"}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Cart Panel (1 col) */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <ShoppingCart className="w-4 h-4 text-emerald-600" />
                      <span>বিক্রয় কার্ট</span>
                    </h2>
                    {cartDetails.lines.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCart([])}
                        className="text-xs text-red-600 hover:underline cursor-pointer"
                      >
                        খালি করুন
                      </button>
                    )}
                  </div>

                  {cartDetails.lines.length === 0 ? (
                    <div className="text-center py-10 text-slate-400 text-xs">
                      বাম পাশের তালিকা থেকে পণ্য নির্বাচন করুন
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {cartDetails.lines.map(({ product, qty, lineTotal }) => (
                        <div
                          key={product.id}
                          className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 truncate">
                              {product.name}
                            </p>
                            <p className="text-xs text-slate-500">
                              {formatCurrencyBangla(product.sale_price)} ×{" "}
                              {toBanglaNumber(qty)} ={" "}
                              <span className="font-bold text-slate-800">
                                {formatCurrencyBangla(lineTotal)}
                              </span>
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => updateCartQty(product.id, qty - 1)}
                              className="w-7 h-7 rounded-lg bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="w-7 text-center text-sm font-bold">
                              {toBanglaNumber(qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQty(product.id, qty + 1)}
                              className="w-7 h-7 rounded-lg bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeFromCart(product.id)}
                              className="w-7 h-7 rounded-lg text-red-500 hover:bg-red-50 flex items-center justify-center cursor-pointer ml-1"
                              title="সরান"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Checkout footer */}
                <div className="border-t border-slate-200 pt-3 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      পেমেন্ট মাধ্যম
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center justify-between text-base font-bold text-slate-900">
                    <span>মোট ({toBanglaNumber(cartDetails.totalQty)} আইটেম)</span>
                    <span className="text-emerald-700 text-lg">
                      {formatCurrencyBangla(cartDetails.total)}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={cartDetails.lines.length === 0}
                    onClick={() => setShowSaleConfirm(true)}
                    className={`w-full py-2.5 rounded-xl text-sm font-bold transition ${
                      cartDetails.lines.length === 0
                        ? "bg-slate-200 text-slate-400 cursor-not-allowed"
                        : "bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm cursor-pointer"
                    }`}
                  >
                    বিক্রয় নিশ্চিত করুন
                  </button>
                </div>
              </div>
            </div>

            {/* Daily Sales History */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    দৈনিক বিক্রয় তালিকা
                  </h2>
                  <p className="text-xs text-slate-500">
                    নির্বাচিত তারিখের মোট (সক্রিয় বিক্রয়):{" "}
                    <span className="font-bold text-emerald-700">
                      {formatCurrencyBangla(selectedDateTotal)}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-slate-400" />
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {filteredSales.length === 0 ? (
                <p className="text-center py-8 text-sm text-slate-400">
                  {selectedDate} তারিখে কোনো বিক্রয় রেকর্ড নেই।
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                        <th className="py-2 pr-3">রসিদ নং</th>
                        <th className="py-2 pr-3">বিবরণ</th>
                        <th className="py-2 pr-3">মাধ্যম</th>
                        <th className="py-2 pr-3 text-right">মোট</th>
                        <th className="py-2 pr-3">স্ট্যাটাস</th>
                        <th className="py-2 text-right">অ্যাকশন</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSales.map((s) => (
                        <tr
                          key={s.id}
                          className={s.voided ? "bg-red-50/40 text-slate-400" : ""}
                        >
                          <td className="py-2.5 pr-3 font-mono text-xs font-bold text-slate-800">
                            {s.receipt_no}
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-700">
                            {s.lines
                              .map((l) => `${l.name} ×${toBanglaNumber(l.qty)}`)
                              .join(", ")}
                            {s.voided && (
                              <span className="block text-[11px] text-red-600 mt-0.5">
                                বাতিলের কারণ: {s.voided.reason}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-600">
                            {s.payment_method || "Cash"}
                          </td>
                          <td
                            className={`py-2.5 pr-3 text-right font-bold ${
                              s.voided
                                ? "line-through text-slate-400"
                                : "text-emerald-700"
                            }`}
                          >
                            {formatCurrencyBangla(s.total)}
                          </td>
                          <td className="py-2.5 pr-3">
                            {s.voided ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-700">
                                বাতিলকৃত
                              </span>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700">
                                সম্পন্ন
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setPrintableSale(s);
                                  setTimeout(() => window.print(), 50);
                                }}
                                className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>প্রিন্ট</span>
                              </button>
                              {!s.voided && s.fund_receipt_id && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setVoidTarget(s);
                                    setVoidReason("");
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-red-200 hover:bg-red-50 text-xs font-semibold text-red-600 inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>বাতিল</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Product Management */}
        {activeTab === "products" && (
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                সকল পণ্য ও স্টক
              </h2>
              <button
                type="button"
                onClick={openCreateProductModal}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>নতুন পণ্য</span>
              </button>
            </div>

            {products.length === 0 ? (
              <p className="text-center py-10 text-sm text-slate-400">
                এখনো কোনো পণ্য যোগ করা হয়নি।
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                      <th className="py-2 pr-3">পণ্যের নাম</th>
                      <th className="py-2 pr-3">একক</th>
                      <th className="py-2 pr-3 text-right">বিক্রয়মূল্য</th>
                      <th className="py-2 pr-3 text-right">বর্তমান স্টক</th>
                      <th className="py-2 pr-3">স্ট্যাটাস</th>
                      <th className="py-2 text-right">অ্যাকশন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {products.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2.5 pr-3 font-semibold text-slate-900">
                          {p.name}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">{p.unit}</td>
                        <td className="py-2.5 pr-3 text-right font-bold text-slate-800">
                          {formatCurrencyBangla(p.sale_price)}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-bold">
                          <span
                            className={
                              p.stock_qty <= 0
                                ? "text-red-600"
                                : p.stock_qty <= 5
                                  ? "text-amber-600"
                                  : "text-emerald-700"
                            }
                          >
                            {toBanglaNumber(p.stock_qty)} {p.unit}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold ${
                              p.is_active
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {p.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"}
                          </span>
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setRestockTarget(p);
                                setRestockQty("10");
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <PackagePlus className="w-3.5 h-3.5" />
                              <span>রিস্টক</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditProductModal(p)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>সম্পাদনা</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleProductActive(p)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Power className="w-3.5 h-3.5" />
                              <span>{p.is_active ? "নিষ্ক্রিয়" : "সক্রিয়"}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal 1: Sale Confirmation (in-app, no native confirm) */}
      {showSaleConfirm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                বিক্রয় নিশ্চিত করুন
              </h3>
              <button
                type="button"
                onClick={() => setShowSaleConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5 max-h-60 overflow-y-auto border-y border-slate-100 py-3 text-sm">
              {cartDetails.lines.map(({ product, qty, lineTotal }) => (
                <div
                  key={product.id}
                  className="flex items-center justify-between"
                >
                  <span className="text-slate-700">
                    {product.name} × {toBanglaNumber(qty)} {product.unit}
                  </span>
                  <span className="font-bold text-slate-900">
                    {formatCurrencyBangla(lineTotal)}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between text-base font-bold">
              <span>সর্বমোট ({paymentMethod})</span>
              <span className="text-emerald-700">
                {formatCurrencyBangla(cartDetails.total)}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              নিশ্চিত করলে <strong>{savedFundName}</strong> ও লেজারে (৪২২০ দোকান বিক্রয় আয়) টাকা জমা হবে এবং পণ্যের স্টক কমে যাবে।
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submittingSale}
                onClick={() => setShowSaleConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={submittingSale}
                onClick={handleConfirmSale}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {submittingSale ? "সংরক্ষণ হচ্ছে..." : "নিশ্চিত ও সংরক্ষণ করুন"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Void Sale Confirmation */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-red-700">
                বিক্রয় রসিদ বাতিল ({voidTarget.receipt_no})
              </h3>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              মোট {formatCurrencyBangla(voidTarget.total)} টাকা{" "}
              <strong>{voidTarget.fund_name || "সাধারণ ফান্ড"}</strong> ও লেজার থেকে রিভার্স হবে এবং বিক্রিত পণ্যের স্টক পুনরায় যোগ হবে।
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                বাতিলের কারণ *
              </label>
              <input
                type="text"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="যেমন: ভুল পণ্য এন্ট্রি / ক্রেতা ফেরত দিয়েছে"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={voiding}
                onClick={() => setVoidTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                disabled={voiding || !voidReason.trim()}
                onClick={handleVoidSale}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {voiding ? "বাতিল হচ্ছে..." : "বাতিল নিশ্চিত করুন"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Create / Edit Product */}
      {showProductModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleSaveProduct}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingProduct ? "পণ্য সম্পাদনা" : "নতুন পণ্য যোগ"}
              </h3>
              <button
                type="button"
                onClick={() => setShowProductModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  পণ্যের নাম *
                </label>
                <input
                  type="text"
                  required
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder="যেমন: খাতা, কলম, বিস্কুট, চা"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    একক *
                  </label>
                  <select
                    value={prodUnit}
                    onChange={(e) => setProdUnit(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {SHOP_PRODUCT_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    বিক্রয়মূল্য (৳) *
                  </label>
                  <input
                    type="number"
                    required
                    min="0.5"
                    step="0.5"
                    value={prodPrice}
                    onChange={(e) => setProdPrice(e.target.value)}
                    placeholder="২০"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {!editingProduct && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    প্রারম্ভিক স্টক
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={prodStock}
                    onChange={(e) => setProdStock(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingProduct}
                onClick={() => setShowProductModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingProduct}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {savingProduct ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 4: Restock Product */}
      {restockTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleRestock}
            className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                স্টক যোগ করুন: {restockTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setRestockTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              বর্তমান স্টক: {toBanglaNumber(restockTarget.stock_qty)}{" "}
              {restockTarget.unit}
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                নতুন যোগকৃত পরিমাণ ({restockTarget.unit}) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="1"
                value={restockQty}
                onChange={(e) => setRestockQty(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={restocking}
                onClick={() => setRestockTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={restocking}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {restocking ? "যোগ হচ্ছে..." : "স্টক যোগ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
