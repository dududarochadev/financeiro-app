import { auth } from '@/lib/auth';
import pool from '@/lib/db';
import { NextResponse } from 'next/server';

// Upsert an observation for a specific transaction instance (transaction_id + month + year)
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { transaction_id, month, year, content } = body;

    if (!transaction_id || !month || !year) {
      return NextResponse.json({ error: 'transaction_id, month, year required' }, { status: 400 });
    }

    // Verify transaction ownership
    const ownerCheck = await pool.query(
      'SELECT id FROM public.transactions WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
      [transaction_id, session.user.id]
    );
    if (ownerCheck.rows.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    if (!content?.trim()) {
      // Empty content = delete
      await pool.query(
        'DELETE FROM public.observations WHERE transaction_id = $1 AND month = $2 AND year = $3',
        [transaction_id, month, year]
      );
      return NextResponse.json({ success: true, deleted: true });
    }

    const result = await pool.query(
      `INSERT INTO public.observations (transaction_id, month, year, content)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (transaction_id, month, year)
       DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()
       RETURNING *`,
      [transaction_id, month, year, content.trim()]
    );

    return NextResponse.json(result.rows[0]);
  } catch (err) {
    console.error('Error upserting observation:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// Delete an observation
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const transaction_id = searchParams.get('transaction_id');
    const month = searchParams.get('month');
    const year = searchParams.get('year');

    if (!transaction_id || !month || !year) {
      return NextResponse.json({ error: 'transaction_id, month, year required' }, { status: 400 });
    }

    // Verify transaction ownership
    const ownerCheck = await pool.query(
      'SELECT id FROM public.transactions WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
      [transaction_id, session.user.id]
    );
    if (ownerCheck.rows.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    await pool.query(
      'DELETE FROM public.observations WHERE transaction_id = $1 AND month = $2 AND year = $3',
      [transaction_id, parseInt(month), parseInt(year)]
    );

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('Error deleting observation:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
