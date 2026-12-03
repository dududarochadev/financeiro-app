'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@/components/layout/AuthProvider';
import type { Transaction, TransactionInput, MonthlySummary, RecurrenceEditScope } from '@/lib/types';

interface UseTransactionsOptions {
  walletId?: string;
  month: number;
  year: number;
  status?: 'pending' | 'paid' | 'cancelled';
}

export function useTransactions({ walletId, month, year, status }: UseTransactionsOptions) {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const { user } = useAuth();
  // Track pending timers so we can cancel them on unmount
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const fetchTransactions = useCallback(async () => {
    if (!user || !walletId) {
      setLoading(false);
      return;
    }

    try {
      const params = new URLSearchParams({
        wallet_id: walletId,
        month: String(month),
        year: String(year),
      });
      if (status) params.set('status', status);

      const res = await fetch(`/api/transactions?${params}`);
      if (!res.ok) throw new Error('Failed to fetch transactions');

      const data = await res.json();
      const sorted = (data as Transaction[]).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'income' ? -1 : 1;
        return a.title.localeCompare(b.title, 'pt-BR');
      });
      setTransactions(sorted);
    } catch (err) {
      console.error('Error fetching transactions:', err);
    }
    setLoading(false);
  }, [user, walletId, month, year, status]);

  useEffect(() => {
    fetchTransactions();
  }, [fetchTransactions]);

  // Clear all pending timers on unmount
  useEffect(() => {
    return () => { timers.current.forEach(clearTimeout); };
  }, []);

  const scheduleWithUndo = (
    optimisticUpdate: () => void,
    revert: () => void,
    commit: () => Promise<void>,
    delay = 5000,
  ): (() => void) => {
    optimisticUpdate();
    let cancelled = false;
    const t = setTimeout(async () => {
      timers.current.delete(t);
      if (!cancelled) await commit();
    }, delay);
    timers.current.add(t);
    return () => {
      cancelled = true;
      clearTimeout(t);
      timers.current.delete(t);
      revert();
    };
  };

  const createTransaction = async (input: TransactionInput): Promise<boolean> => {
    if (!user) return false;
    try {
      const res = await fetch('/api/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) { console.error('Error creating transaction:', await res.text()); return false; }
      await fetchTransactions();
      return true;
    } catch (err) {
      console.error('Error creating transaction:', err);
      return false;
    }
  };

  // Returns cancel() for undo support
  const updateTransaction = async (id: string, input: Partial<TransactionInput>): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previous = transactions.find((t) => t.id === id);
    if (!previous) return { ok: false };

    const cancel = scheduleWithUndo(
      () => setTransactions((prev) => prev.map((t) => t.id === id ? { ...t, ...input } as Transaction : t)),
      () => setTransactions((prev) => prev.map((t) => t.id === id ? previous : t)),
      async () => {
        const res = await fetch('/api/transactions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, ...input }),
        });
        if (!res.ok) { console.error('Error updating transaction:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  const markAsPaid = async (id: string, paidAmount?: number): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previous = transactions.find((t) => t.id === id);
    if (!previous) return { ok: false };
    const now = new Date().toISOString();

    const cancel = scheduleWithUndo(
      () => setTransactions((prev) => prev.map((t) =>
        t.id === id ? { ...t, status: 'paid' as const, paid_amount: paidAmount ?? t.paid_amount, paid_at: now } : t
      )),
      () => setTransactions((prev) => prev.map((t) => t.id === id ? previous : t)),
      async () => {
        const res = await fetch('/api/transactions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, status: 'paid', paid_amount: paidAmount ?? null, paid_at: now }),
        });
        if (!res.ok) { console.error('Error marking as paid:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  const markAsPending = async (id: string): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previous = transactions.find((t) => t.id === id);
    if (!previous) return { ok: false };

    const cancel = scheduleWithUndo(
      () => setTransactions((prev) => prev.map((t) =>
        t.id === id ? { ...t, status: 'pending' as const, paid_amount: null, paid_at: null } : t
      )),
      () => setTransactions((prev) => prev.map((t) => t.id === id ? previous : t)),
      async () => {
        const res = await fetch('/api/transactions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, status: 'pending', paid_amount: null, paid_at: null }),
        });
        if (!res.ok) { console.error('Error marking as pending:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  const markGroupAsPaid = async (groupName: string): Promise<{ ok: boolean; cancel?: () => void }> => {
    const pendingInGroup = transactions.filter((t) => t.group === groupName && t.status === 'pending');
    const previousSnapshot = [...transactions];
    const now = new Date().toISOString();

    const cancel = scheduleWithUndo(
      () => setTransactions((prev) => prev.map((t) =>
        t.group === groupName && t.status === 'pending'
          ? { ...t, status: 'paid' as const, paid_amount: t.expected_amount, paid_at: now }
          : t
      )),
      () => setTransactions(previousSnapshot),
      async () => {
        for (const t of pendingInGroup) {
          await fetch('/api/transactions', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: t.id, status: 'paid', paid_amount: t.expected_amount, paid_at: now }),
          });
        }
      },
    );
    return { ok: true, cancel };
  };

  const deleteTransaction = async (id: string): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previous = transactions.find((t) => t.id === id);
    if (!previous) return { ok: false };

    const cancel = scheduleWithUndo(
      () => setTransactions((prev) => prev.filter((t) => t.id !== id)),
      () => setTransactions((prev) => {
        // Re-insert in original position
        const idx = transactions.findIndex((t) => t.id === id);
        const next = [...prev];
        next.splice(idx, 0, previous);
        return next;
      }),
      async () => {
        const res = await fetch(`/api/transactions?id=${id}&scope=this`, { method: 'DELETE' });
        if (!res.ok) { console.error('Error deleting transaction:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  const deleteTransactionScope = async (id: string, scope: RecurrenceEditScope): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previousSnapshot = [...transactions];
    const tx = transactions.find((t) => t.id === id);
    if (!tx) return { ok: false };

    // Optimistically remove affected rows
    const optimisticRemove = () => {
      setTransactions((prev) => {
        if (scope === 'this') return prev.filter((t) => t.id !== id);
        const rootId = tx.template_id || id;
        return prev.filter((t) => {
          if (scope === 'all') return t.id !== rootId && t.template_id !== rootId;
          // this_and_future
          const isSeries = t.id === rootId || t.template_id === rootId;
          if (!isSeries) return true;
          return t.year < tx.year || (t.year === tx.year && t.month < tx.month);
        });
      });
    };

    const cancel = scheduleWithUndo(
      optimisticRemove,
      () => setTransactions(previousSnapshot),
      async () => {
        const res = await fetch(`/api/transactions?id=${id}&scope=${scope}`, { method: 'DELETE' });
        if (!res.ok) { console.error('Error deleting scope:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  const updateTransactionScope = async (id: string, scope: RecurrenceEditScope, input: Partial<TransactionInput>): Promise<{ ok: boolean; cancel?: () => void }> => {
    const previousSnapshot = [...transactions];

    const cancel = scheduleWithUndo(
      () => {
        // Optimistically update visible rows in this month
        setTransactions((prev) => prev.map((t) => {
          if (scope === 'this') return t.id === id ? { ...t, ...input } as Transaction : t;
          const rootId = previousSnapshot.find((r) => r.id === id)?.template_id || id;
          const isSeries = t.id === rootId || t.template_id === rootId;
          if (!isSeries) return t;
          if (scope === 'all') return { ...t, ...input } as Transaction;
          // this_and_future
          const ref = previousSnapshot.find((r) => r.id === id)!;
          if (t.year > ref.year || (t.year === ref.year && t.month >= ref.month)) return { ...t, ...input } as Transaction;
          return t;
        }));
      },
      () => setTransactions(previousSnapshot),
      async () => {
        const res = await fetch('/api/transactions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, scope, ...input }),
        });
        if (!res.ok) { console.error('Error updating scope:', await res.text()); await fetchTransactions(); }
      },
    );
    return { ok: true, cancel };
  };

  // --- Derived data ---

  const summary: MonthlySummary = {
    pending_total: transactions
      .filter((t) => t.status === 'pending' && t.type === 'expense')
      .reduce((acc, t) => acc + Number(t.expected_amount), 0),
    paid_total: transactions
      .filter((t) => t.status === 'paid' && t.type === 'expense')
      .reduce((acc, t) => acc + Number(t.paid_amount ?? t.expected_amount), 0),
    income_total: transactions
      .filter((t) => t.type === 'income')
      .reduce((acc, t) => acc + Number(t.paid_amount ?? t.expected_amount), 0),
    expected_balance: 0,
  };
  summary.expected_balance = summary.income_total - summary.pending_total;

  const pendingTransactions = transactions.filter((t) => t.status === 'pending');
  const paidTransactions = transactions.filter((t) => t.status === 'paid');

  return {
    transactions,
    pendingTransactions,
    paidTransactions,
    summary,
    loading,
    createTransaction,
    updateTransaction,
    updateTransactionScope,
    markAsPaid,
    markAsPending,
    markGroupAsPaid,
    deleteTransaction,
    deleteTransactionScope,
    refresh: fetchTransactions,
  };
}
