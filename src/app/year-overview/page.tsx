'use client';

import { useState, useMemo, Fragment } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/layout/AuthProvider';
import { Header } from '@/components/layout/Header';
import { useMonth } from '@/hooks/useMonth';
import { useWallets } from '@/hooks/useWallets';
import { useYearTransactions } from '@/hooks/useYearTransactions';
import { formatCurrency, getMonthNameShort } from '@/lib/utils';
import { buildYearCsv, downloadCsv } from '@/lib/yearCsv';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ArrowLeft, ChevronLeft, ChevronRight, Download } from 'lucide-react';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

export default function YearOverviewPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const { year, goToPreviousYear, goToNextYear } = useMonth();
  const { wallets, selectedWallet, loading: walletsLoading, createWallet, switchWallet } = useWallets();
  const {
    transactions,
    groups,
    monthlySummaries,
    groupMonthMap,
    incomeGroups,
    incomeMonthMap,
    yearTotal,
    loading: txLoading,
  } = useYearTransactions(selectedWallet?.id, year);

  const [expandAll, setExpandAll] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  const isExpanded = (key: string) => expandAll || expandedGroups.has(key);

  const handleExportCsv = () => {
    const csv = buildYearCsv({
      monthLabels: MONTHS.map((m) => getMonthNameShort(m)),
      incomeGroups,
      incomeMonthMap,
      expenseGroups: groups,
      expenseMonthMap: groupMonthMap,
      monthlySummaries,
      yearTotal,
    });
    const walletName = (selectedWallet?.name ?? 'carteira').replace(/[^\w-]+/g, '-');
    downloadCsv(`visao-anual-${walletName}-${year}.csv`, csv);
  };

  interface TitleMonthAgg {
    total: number;
    allPaid: boolean;
  }

  // Aggregate transactions by title within each group for expanded view
  // Split by type so income sub-rows only show income transactions, and vice versa
  const { incomeTitleAggsByGroup, expenseTitleAggsByGroup } = useMemo(() => {
    const incomeMap = new Map<string, Map<string, Map<number, TitleMonthAgg>>>();
    const expenseMap = new Map<string, Map<string, Map<number, TitleMonthAgg>>>();

    for (const tx of transactions) {
      const amount = tx.status === 'paid'
        ? Number(tx.paid_amount ?? tx.expected_amount)
        : Number(tx.expected_amount);

      const targetMap = tx.type === 'income' ? incomeMap : expenseMap;

      let titleMap = targetMap.get(tx.group);
      if (!titleMap) {
        titleMap = new Map();
        targetMap.set(tx.group, titleMap);
      }

      let monthMap = titleMap.get(tx.title);
      if (!monthMap) {
        monthMap = new Map();
        titleMap.set(tx.title, monthMap);
      }

      let agg = monthMap.get(tx.month);
      if (!agg) {
        agg = { total: 0, allPaid: true };
        monthMap.set(tx.month, agg);
      }

      agg.total += amount;
      if (tx.status !== 'paid') agg.allPaid = false;
    }

    return { incomeTitleAggsByGroup: incomeMap, expenseTitleAggsByGroup: expenseMap };
  }, [transactions]);

  if (authLoading || walletsLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        month={1}
        year={year}
        wallet={selectedWallet}
        wallets={wallets}
        onPreviousMonth={goToPreviousYear}
        onNextMonth={goToNextYear}
        onWalletChange={switchWallet}
        onAddWallet={() => {}}
      />

      <main className="mx-auto w-full max-w-[1600px] flex-1 space-y-4 px-2 sm:px-4 py-4 pb-24">
        {/* Header */}
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground"
            onClick={() => router.push('/dashboard')}
          >
            <ArrowLeft className="h-4 w-4" />
            Voltar
          </Button>
          <div className="flex-1 text-center">
            <h1 className="text-lg font-bold">Visão Anual</h1>
            <p className="text-xs text-muted-foreground">Planilha de {year}</p>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon-xs" onClick={goToPreviousYear}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="w-16 text-center text-sm font-semibold">{year}</span>
            <Button variant="outline" size="icon-xs" onClick={goToNextYear}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {!selectedWallet ? (
          <div className="flex flex-col items-center justify-center gap-4 py-16">
            <p className="text-muted-foreground">Selecione uma carteira para ver a visão anual.</p>
          </div>
        ) : txLoading ? (
          <div className="flex items-center justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-4 border-muted border-t-primary" />
          </div>
        ) : (
          <>
            {/* Year summary cards */}
            <div className="grid grid-cols-3 gap-2">
              <Card>
                <CardContent className="p-3 text-center">
                  <p className="text-xs text-muted-foreground">Total despesas</p>
                  <p className="text-sm sm:text-lg font-bold tabular-nums text-red-500">
                    {formatCurrency(yearTotal.pending + yearTotal.paid)}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3 text-center">
                  <p className="text-xs text-muted-foreground">Total receitas</p>
                  <p className="text-sm sm:text-lg font-bold tabular-nums text-emerald-600">
                    {formatCurrency(yearTotal.income)}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3 text-center">
                  <p className="text-xs text-muted-foreground">Saldo anual</p>
                  <p className={`text-sm sm:text-lg font-bold tabular-nums ${
                    yearTotal.income - yearTotal.pending - yearTotal.paid >= 0
                      ? 'text-emerald-600'
                      : 'text-red-500'
                  }`}>
                    {formatCurrency(yearTotal.income - yearTotal.pending - yearTotal.paid)}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Export + expand toggle */}
            <div className="flex items-center justify-between">
              <button
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/30 hover:text-foreground transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Exportar CSV
              </button>
              <button
                onClick={() => { setExpandAll(!expandAll); setExpandedGroups(new Set()); }}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted/30 hover:text-foreground transition-colors"
              >
                {expandAll ? (
                  <>▲ Recolher tudo</>
                ) : (
                  <>▼ Expandir tudo</>
                )}
              </button>
            </div>

            {/* Table */}
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full lg:table-fixed min-w-[700px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="sticky left-0 z-10 bg-muted px-3 py-2.5 text-xs font-semibold text-muted-foreground w-[120px] lg:w-[160px]">
                      Grupo
                    </th>
                    {MONTHS.map((m) => {
                      const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                      return (
                        <th key={m} className={`px-2 py-2.5 text-right text-xs font-semibold text-muted-foreground min-w-[60px] lg:w-[7%] ${isCurrent ? 'bg-primary/20 text-primary' : ''}`}>
                          {getMonthNameShort(m)}
                        </th>
                      );
                    })}
                    <th className="px-3 py-2.5 text-right text-xs font-semibold text-muted-foreground min-w-[72px] lg:w-[8%] border-l border-border">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">

                  {/* ── RECEITAS SECTION ── */}
                  <tr className="bg-emerald-50 dark:bg-emerald-950/20 border-b border-emerald-200 dark:border-emerald-800/20">
                    <td colSpan={14} className="px-3 py-1 text-[10px] font-bold tracking-widest uppercase text-emerald-600/70">
                      Receitas
                    </td>
                  </tr>

                  {incomeGroups.map((group) => {
                    const monthMap = incomeMonthMap.get(group);
                    const key = `income-${group}`;
                    const expanded = isExpanded(key);
                    const titleMap = incomeTitleAggsByGroup.get(group);
                    let groupTotal = 0;
                    MONTHS.forEach((m) => {
                      const entry = monthMap?.get(m);
                      groupTotal += (entry?.pending ?? 0) + (entry?.paid ?? 0);
                    });

                    const sortedTitles = titleMap
                      ? [...titleMap.entries()].sort(([, mapA], [, mapB]) => {
                          const firstA = Math.min(...mapA.keys());
                          const firstB = Math.min(...mapB.keys());
                          return firstA !== firstB ? firstA - firstB : Math.max(...mapA.keys()) - Math.max(...mapB.keys());
                        })
                      : [];

                    return (
                      <Fragment key={key}>
                        {/* Sub-rows ABOVE the group total */}
                        {expanded && sortedTitles.map(([title, tMap]) => {
                          let titleTotal = 0;
                          return (
                            <tr key={title} className="bg-card">
                              <td className="sticky left-0 z-10 bg-card px-3 py-1 pl-7 text-xs text-muted-foreground/60 truncate">
                                {title}
                              </td>
                              {MONTHS.map((m) => {
                                const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                                const agg = tMap.get(m);
                                if (!agg) return <td key={m} className={`px-2 py-1 text-right text-[11px] text-muted-foreground/20 ${isCurrent ? 'bg-primary/5' : ''}`}>·</td>;
                                titleTotal += agg.total;
                                const bgCls = agg.allPaid ? 'bg-emerald-100 dark:bg-emerald-900/40' : isCurrent ? 'bg-primary/5' : '';
                                return (
                                  <td key={m} className={`px-2 py-1 text-right tabular-nums text-[11px] ${bgCls} ${agg.allPaid ? 'dark:text-emerald-400 text-emerald-700' : 'text-foreground/60'}`}>
                                    {formatCurrency(agg.total)}
                                  </td>
                                );
                              })}
                              <td className="px-3 py-1 text-right tabular-nums text-[11px] text-muted-foreground/60 border-l border-border">
                                {formatCurrency(titleTotal)}
                              </td>
                            </tr>
                          );
                        })}

                        {/* Group total row */}
                        <tr
                          className="bg-card hover:bg-muted/20 cursor-pointer select-none"
                          onClick={() => toggleGroup(key)}
                        >
                          <td className="sticky left-0 z-10 bg-card px-3 py-2 text-xs font-semibold text-emerald-600 truncate">
                            <span className="mr-1.5 text-muted-foreground/50">{expanded ? '▲' : '▼'}</span>
                            {group}
                          </td>
                          {MONTHS.map((m) => {
                            const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                            const entry = monthMap?.get(m);
                            const pending = entry?.pending ?? 0;
                            const paid = entry?.paid ?? 0;
                            const total = pending + paid;
                            if (total === 0) return <td key={m} className={`px-2 py-2 text-right text-muted-foreground/30 text-xs ${isCurrent ? 'bg-primary/5' : ''}`}>-</td>;
                            const isPaid = paid > 0 && pending === 0;
                            const bgCls = isPaid ? 'bg-emerald-100 dark:bg-emerald-900/30' : isCurrent ? 'bg-primary/5' : '';
                            return (
                              <td key={m} className={`px-2 py-2 text-right tabular-nums text-xs font-medium ${bgCls} ${isPaid ? 'dark:text-emerald-400 text-emerald-700' : 'text-foreground'}`}>
                                {formatCurrency(total)}
                              </td>
                            );
                          })}
                          <td className="px-3 py-2 text-right tabular-nums text-xs font-bold text-emerald-600 border-l border-border">
                            {groupTotal > 0 ? formatCurrency(groupTotal) : '-'}
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}

                  {/* Income total row */}
                  {incomeGroups.length > 1 && (
                    <tr className="bg-emerald-50 dark:bg-emerald-950/30 border-t border-emerald-200 dark:border-emerald-800/30">
                      <td className="sticky left-0 z-10 bg-emerald-50 dark:bg-emerald-950 px-3 py-2 text-xs font-bold text-emerald-600">
                        Total Receitas
                      </td>
                      {MONTHS.map((m) => {
                        const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                        const total = monthlySummaries[m - 1].income_total;
                        return (
                          <td key={m} className={`px-2 py-2 text-right tabular-nums text-xs font-bold text-emerald-600 ${isCurrent ? 'bg-primary/5' : ''}`}>
                            {total > 0 ? formatCurrency(total) : '-'}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 text-right tabular-nums text-xs font-bold text-emerald-600 border-l border-border">
                        {formatCurrency(yearTotal.income)}
                      </td>
                    </tr>
                  )}

                  {/* ── DESPESAS SECTION ── */}
                  <tr className="bg-muted/20 border-b border-border">
                    <td colSpan={14} className="px-3 py-1 text-[10px] font-bold tracking-widest uppercase text-muted-foreground/60">
                      Despesas
                    </td>
                  </tr>

                  {groups.map((group) => {
                    const monthMap = groupMonthMap.get(group);
                    const key = `expense-${group}`;
                    const expanded = isExpanded(key);
                    const titleMap = expenseTitleAggsByGroup.get(group);
                    let groupTotal = 0;
                    MONTHS.forEach((m) => {
                      const entry = monthMap?.get(m);
                      groupTotal += (entry?.pending ?? 0) + (entry?.paid ?? 0);
                    });

                    const sortedTitles = titleMap
                      ? [...titleMap.entries()].sort(([, mapA], [, mapB]) => {
                          const firstA = Math.min(...mapA.keys());
                          const firstB = Math.min(...mapB.keys());
                          return firstA !== firstB ? firstA - firstB : Math.max(...mapA.keys()) - Math.max(...mapB.keys());
                        })
                      : [];

                    return (
                      <Fragment key={key}>
                        {/* Sub-rows ABOVE the group total */}
                        {expanded && sortedTitles.map(([title, tMap]) => {
                          let titleTotal = 0;
                          return (
                            <tr key={title} className="bg-muted/10">
                              <td className="sticky left-0 z-10 bg-card px-3 py-1 pl-7 text-xs text-muted-foreground/60 truncate">
                                {title}
                              </td>
                              {MONTHS.map((m) => {
                                const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                                const agg = tMap.get(m);
                                if (!agg) return <td key={m} className={`px-2 py-1 text-right text-[11px] text-muted-foreground/20 ${isCurrent ? 'bg-primary/5' : ''}`}>·</td>;
                                titleTotal += agg.total;
                                const bgCls = agg.allPaid ? 'bg-emerald-100 dark:bg-emerald-900/30' : isCurrent ? 'bg-primary/5' : '';
                                return (
                                  <td key={m} className={`px-2 py-1 text-right tabular-nums text-[11px] ${bgCls} ${agg.allPaid ? 'dark:text-emerald-400 text-emerald-700' : 'text-foreground/60'}`}>
                                    {formatCurrency(agg.total)}
                                  </td>
                                );
                              })}
                              <td className="px-3 py-1 text-right tabular-nums text-[11px] text-muted-foreground/60 border-l border-border">
                                {formatCurrency(titleTotal)}
                              </td>
                            </tr>
                          );
                        })}

                        {/* Group total row */}
                        <tr
                          className="bg-card hover:bg-muted/20 cursor-pointer select-none"
                          onClick={() => toggleGroup(key)}
                        >
                          <td className="sticky left-0 z-10 bg-card px-3 py-2 text-xs font-medium text-foreground truncate">
                            <span className="mr-1.5 text-muted-foreground/50">{expanded ? '▲' : '▼'}</span>
                            {group}
                          </td>
                          {MONTHS.map((m) => {
                            const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                            const entry = monthMap?.get(m);
                            const pending = entry?.pending ?? 0;
                            const paid = entry?.paid ?? 0;
                            const total = pending + paid;
                            if (total === 0) return <td key={m} className={`px-2 py-2 text-right text-muted-foreground/30 text-xs ${isCurrent ? 'bg-primary/5' : ''}`}>-</td>;
                            const isPaid = paid > 0 && pending === 0;
                            const bgCls = isPaid ? 'bg-emerald-100 dark:bg-emerald-900/30' : isCurrent ? 'bg-primary/5' : '';
                            return (
                              <td key={m} className={`px-2 py-2 text-right tabular-nums text-xs font-medium ${bgCls} ${isPaid ? 'dark:text-emerald-400 text-emerald-700' : 'text-foreground'}`}>
                                {formatCurrency(total)}
                              </td>
                            );
                          })}
                          <td className="px-3 py-2 text-right tabular-nums text-xs font-semibold border-l border-border">
                            {groupTotal > 0 ? formatCurrency(groupTotal) : '-'}
                          </td>
                        </tr>
                      </Fragment>
                    );
                  })}

                  {/* Total despesas row */}
                  <tr className="border-t-2 border-border bg-muted/30">
                    <td className="sticky left-0 z-10 bg-muted px-3 py-2.5 text-xs font-bold text-red-500">
                      Total Despesas
                    </td>
                    {MONTHS.map((m) => {
                      const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                      const total = monthlySummaries[m - 1].pending_total + monthlySummaries[m - 1].paid_total;
                      return (
                        <td key={m} className={`px-2 py-2.5 text-right tabular-nums text-xs font-bold ${isCurrent ? 'bg-primary/5' : ''} ${total > 0 ? 'text-red-500' : 'text-muted-foreground/30'}`}>
                          {total > 0 ? formatCurrency(total) : '-'}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5 text-right tabular-nums text-xs font-bold text-red-500 border-l border-border">
                      {formatCurrency(yearTotal.pending + yearTotal.paid)}
                    </td>
                  </tr>

                  {/* Saldo row */}
                  <tr className="border-t border-border">
                    <td className="sticky left-0 z-10 bg-card px-3 py-2.5 text-xs font-bold">
                      Saldo
                    </td>
                    {MONTHS.map((m) => {
                      const isCurrent = m === new Date().getMonth() + 1 && year === new Date().getFullYear();
                      const balance = monthlySummaries[m - 1].expected_balance;
                      return (
                        <td key={m} className={`px-2 py-2.5 text-right tabular-nums text-xs font-bold ${isCurrent ? 'bg-primary/5' : ''} ${balance >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                          {formatCurrency(balance)}
                        </td>
                      );
                    })}
                    <td className={`px-3 py-2.5 text-right tabular-nums text-xs font-bold border-l border-border ${yearTotal.income - yearTotal.pending - yearTotal.paid >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                      {formatCurrency(yearTotal.income - yearTotal.pending - yearTotal.paid)}
                    </td>
                  </tr>

                </tbody>
              </table>
            </div>

            <p className="text-center text-xs text-muted-foreground">
              Clique em um grupo para expandir os itens detalhados
            </p>
          </>
        )}
      </main>
    </div>
  );
}
