import { auth } from '@/lib/auth';
import pool from '@/lib/db';
import { NextResponse } from 'next/server';

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const result = await pool.query(
    'SELECT theme FROM public.profiles WHERE id = $1',
    [session.user.id]
  );
  if (result.rows.length === 0) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json(result.rows[0]);
}

export async function PATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json();
  const { theme } = body;
  if (theme !== 'dark' && theme !== 'light') {
    return NextResponse.json({ error: 'Invalid theme' }, { status: 400 });
  }

  await pool.query(
    'UPDATE public.profiles SET theme = $1, updated_at = NOW() WHERE id = $2',
    [theme, session.user.id]
  );
  return NextResponse.json({ theme });
}
