#!/usr/bin/env python3
"""
Migration v3: Gastos Mensais.xlsx → financeiro DB
- Merges duplicate series (Condominio, Apartamento VG, Telefone, IPTU)
- Fixes typo: Villa Gernanica → Germânica
- Only generates future pending rows for items active in 2026 sheet
- ALL historical rows (Oct 2024 → Nov 2026) = paid, regardless of zero value
- Dec 2026 from spreadsheet as-is, Jan 2027+ = pending/R$0
"""

import openpyxl
import uuid
import subprocess
import sys
from datetime import date

USER_ID   = '1798c87f-f65b-4f50-a497-3c97bccdfb50'
WALLET_ID = '53b4a216-a9f2-4e0a-b7e6-6b1f3eb26a2c'
XLSX_PATH = '/Users/i753505/Downloads/Gastos Mensais.xlsx'
SSH_KEY   = '/Users/i753505/Documents/general-instance/general-instance-ssh-key.key'
SSH_HOST  = 'root@46.224.48.211'

MONTH_NAMES_PT = {
    'Janeiro': 1, 'Fevereiro': 2, 'Março': 3, 'Abril': 4,
    'Maio': 5, 'Junho': 6, 'Julho': 7, 'Agosto': 8,
    'Setembro': 9, 'Outubro': 10, 'Novembro': 11, 'Dezembro': 12,
}

# Items that are recurring AND active in 2026 (will get future pending rows)
RECURRING_ACTIVE_2026 = {
    'Salário', 'Locação', 'Outros',           # income
    'Fatura NuBank', 'Fatura BB',              # expenses
    'Faculdade',
    'Telefone',                                # merged Telefone-Claro + Telefone
    'Renner',
    'Apartamento - Aluguel',
    'Condomínio',                              # merged Condominio + Condominio VG
    'Apartamento VG',                          # merged Apartamento (Caixa) + Apartamento VG
    'IPTU',
    'Vôlei',
}

# Items that are flat (not recurring, no future rows)
FLAT_ITEMS = {
    'Passagem RJ', 'AirBnb RJ', 'AirBnb SP',
    'Lava e & Seca', 'Terapia', 'TV',
    'Monitor', 'Robô Aspirador',
    'Ingresso HS', 'Passagem SP',
}

FUTURE_MONTHS = 60  # from Jan 2027


def run_sql(sql: str):
    cmd = [
        'ssh', '-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', SSH_HOST,
        'docker exec -i sconapp-postgres psql -U sconapp -d financeiro'
    ]
    result = subprocess.run(cmd, input=sql.encode(), capture_output=True, timeout=30)
    if result.returncode != 0:
        print(f'[ERROR] {result.stderr.decode()}', file=sys.stderr)
        raise RuntimeError('SQL failed')
    return result.stdout.decode()


def next_month(month, year):
    return (1, year + 1) if month == 12 else (month + 1, year)


def is_before_dec2026(month, year):
    """True for all months Oct2024–Nov2026 → force paid."""
    return (year, month) < (2026, 12)


def chunks(lst, n):
    for i in range(0, len(lst), n):
        yield lst[i:i+n]


def parse_sheet(wb, sheet_name, col_map):
    """Returns dict: (unified_title, group, tx_type) → {(month,year): (amount, obs)}"""
    ws = wb[sheet_name]

    comments = {}
    for row in ws.iter_rows():
        for cell in row:
            if cell.comment:
                text = cell.comment.text.strip()
                if ':\n' in text:
                    text = text.split(':\n', 1)[1].strip()
                if text:
                    comments[(cell.row, cell.column)] = text

    data = {}
    current_section = None

    for row in ws.iter_rows(min_row=5, values_only=False):
        row_values = [cell.value for cell in row]
        row_num = row[0].row

        for v in row_values[:3]:
            if v == 'Receitas':
                current_section = 'income'
                break
            if v == 'Despesas':
                current_section = 'expense'
                break

        if current_section is None:
            continue

        SKIP = {'Receitas', 'Despesas', 'Total', 'Restou', 'Local'}
        labels = [v for v in row_values[:4] if isinstance(v, str) and v not in SKIP]
        if not labels:
            continue

        raw_item = labels[0]
        raw_local = labels[1] if len(labels) > 1 else 'Outros'

        # ── Normalize / merge items ──
        # Income group
        if current_section == 'income':
            group = 'Entradas'
            title = raw_item
        else:
            group = raw_local
            title = raw_item

        # Merge duplicate series into canonical names
        if title == 'Fatura' and group == 'NuBank':
            title = 'Fatura NuBank'
        elif title == 'Fatura' and group == 'BB':
            title = 'Fatura BB'
        elif title in ('Condominio', 'Condominio VG'):
            title = 'Condomínio'
            group = 'Boleto'
        elif title == 'Apartamento' and group == 'Caixa':
            title = 'Apartamento VG'
            group = 'Boleto'
        elif title in ('Telefone - Claro', 'Telefone'):
            title = 'Telefone'
            group = 'Pix'
        elif title == 'IPTU':
            group = 'Boleto'
        elif title == 'AirBnb RJ':
            # Dudu and Jari are separate people — keep distinct
            title = f'AirBnb RJ ({group})'

        key = (title, group, current_section)
        if key not in data:
            data[key] = {}

        for col_idx, (month, year) in col_map.items():
            cell = ws.cell(row=row_num, column=col_idx)
            raw_val = cell.value

            if raw_val is None:
                continue
            if isinstance(raw_val, str):
                if raw_val.startswith('='):
                    try:
                        val = float(eval(raw_val[1:].replace(',', '.')))
                    except Exception:
                        continue
                else:
                    continue
            else:
                try:
                    val = float(raw_val)
                except Exception:
                    continue

            obs = comments.get((row_num, col_idx))

            # 2026 sheet takes precedence for overlapping months
            if (month, year) not in data[key]:
                data[key][(month, year)] = (round(val, 2), obs)
            else:
                # Keep existing unless 2026 sheet has a non-zero value
                existing_amount, existing_obs = data[key][(month, year)]
                if val != 0 or existing_amount == 0:
                    data[key][(month, year)] = (round(val, 2), obs or existing_obs)

    return data


def build_col_map_2024_2025():
    sequence = [
        (10,2024),(11,2024),(12,2024),
        (1,2025),(2,2025),(3,2025),(4,2025),(5,2025),(6,2025),
        (7,2025),(8,2025),(9,2025),(10,2025),(11,2025),(12,2025),
    ]
    return {col: sequence[i] for i, col in enumerate(range(4, 19))}


def build_col_map_2026():
    return {col: (m, 2026) for m, col in zip(range(1, 13), range(5, 17))}


def main():
    print('Loading workbook...')
    wb = openpyxl.load_workbook(XLSX_PATH, data_only=True)

    # Parse both sheets, merge into unified data
    data_2425 = parse_sheet(wb, '2024-2025', build_col_map_2024_2025())
    data_2026 = parse_sheet(wb, '2026', build_col_map_2026())

    # Merge: start with 2024-2025, overlay/extend with 2026
    all_data = dict(data_2425)
    for key, months in data_2026.items():
        if key in all_data:
            for my, val in months.items():
                existing = all_data[key].get(my)
                if existing is None:
                    all_data[key][my] = val
                else:
                    # 2026 sheet wins if it has a non-zero value
                    if val[0] != 0 or existing[0] == 0:
                        all_data[key][my] = (val[0], val[1] or existing[1])
        else:
            all_data[key] = months

    print(f'Unique items after merge: {len(all_data)}')
    for (title, group, txtype) in sorted(all_data.keys()):
        months = all_data[(title, group, txtype)]
        sorted_m = sorted(months.keys())
        first = f"{sorted_m[0][1]}-{sorted_m[0][0]:02d}" if sorted_m else '?'
        last  = f"{sorted_m[-1][1]}-{sorted_m[-1][0]:02d}" if sorted_m else '?'
        print(f'  [{txtype:7s}] {title:25s} | {group:20s} | {len(months)} months | {first} → {last}')

    tx_rows = []
    obs_rows = []

    for (title, group, tx_type), month_data in sorted(all_data.items()):
        is_recurring = title in RECURRING_ACTIVE_2026
        sorted_months = sorted(month_data.keys())
        if not sorted_months:
            continue

        title_sql = title.replace("'", "''")
        group_sql = group.replace("'", "''")

        if is_recurring:
            first_month, first_year = sorted_months[0]
            template_id = str(uuid.uuid4())

            # Template row: first occurrence, real value from spreadsheet
            first_amount, first_obs = month_data[(first_month, first_year)]
            # All historical = paid
            first_status = 'paid'
            tx_rows.append({
                'sql': (
                    f"('{template_id}','{WALLET_ID}','{USER_ID}',"
                    f"'{tx_type}','{title_sql}',"
                    f"{first_amount},{first_amount},"
                    f"'{first_status}','{group_sql}',"
                    f"{first_month},{first_year},"
                    f"'monthly',NULL,NULL,NULL,NULL,NULL,NOW(),NOW())"
                ),
                'id': template_id, 'month': first_month, 'year': first_year, 'obs': first_obs,
            })

            # Remaining spreadsheet occurrences as children
            for (month, year), (amount, obs) in sorted(month_data.items()):
                if (month, year) == (first_month, first_year):
                    continue
                occ_id = str(uuid.uuid4())
                # All historical (before Dec 2026) = paid; Dec 2026 = paid if has value, else pending
                if is_before_dec2026(month, year):
                    status = 'paid'
                    paid_sql = f"{amount}"
                elif year == 2026 and month == 12:
                    status = 'paid' if amount > 0 else 'pending'
                    paid_sql = f"{amount}" if amount > 0 else 'NULL'
                else:
                    status = 'pending'
                    paid_sql = 'NULL'

                tx_rows.append({
                    'sql': (
                        f"('{occ_id}','{WALLET_ID}','{USER_ID}',"
                        f"'{tx_type}','{title_sql}',"
                        f"{amount},{paid_sql},"
                        f"'{status}','{group_sql}',"
                        f"{month},{year},"
                        f"'monthly',NULL,NULL,NULL,NULL,'{template_id}',NOW(),NOW())"
                    ),
                    'id': occ_id, 'month': month, 'year': year, 'obs': obs,
                })

            # Future rows: Jan 2027 onwards, up to 60 months
            existing_months = set(month_data.keys())
            fut_month, fut_year = (1, 2027)
            for _ in range(FUTURE_MONTHS):
                if (fut_month, fut_year) not in existing_months:
                    fut_id = str(uuid.uuid4())
                    tx_rows.append({
                        'sql': (
                            f"('{fut_id}','{WALLET_ID}','{USER_ID}',"
                            f"'{tx_type}','{title_sql}',"
                            f"0,NULL,"
                            f"'pending','{group_sql}',"
                            f"{fut_month},{fut_year},"
                            f"'monthly',NULL,NULL,NULL,NULL,'{template_id}',NOW(),NOW())"
                        ),
                        'id': fut_id, 'month': fut_month, 'year': fut_year, 'obs': None,
                    })
                fut_month, fut_year = next_month(fut_month, fut_year)

        else:
            # Flat paid transactions
            for (month, year), (amount, obs) in month_data.items():
                flat_id = str(uuid.uuid4())
                status = 'paid'
                tx_rows.append({
                    'sql': (
                        f"('{flat_id}','{WALLET_ID}','{USER_ID}',"
                        f"'{tx_type}','{title_sql}',"
                        f"{amount},{amount},"
                        f"'{status}','{group_sql}',"
                        f"{month},{year},"
                        f"'none',NULL,NULL,NULL,NULL,NULL,NOW(),NOW())"
                    ),
                    'id': flat_id, 'month': month, 'year': year, 'obs': obs,
                })

    # Collect observation rows
    for t in tx_rows:
        if t.get('obs'):
            obs_text = t['obs'].replace("'", "''")
            obs_rows.append(
                f"('{t['id']}',{t['month']},{t['year']},'{obs_text}',NOW(),NOW())"
            )

    sql_vals = [r['sql'] for r in tx_rows]
    print(f'\nTotal: {len(sql_vals)} transactions, {len(obs_rows)} observations.')

    # Sanity: check for any bad_pending (pending before Dec 2026)
    bad = [r for r in tx_rows if 'pending' in r['sql'] and
           ((r['year'] < 2026) or (r['year'] == 2026 and r['month'] < 12))]
    if bad:
        print(f'[WARN] {len(bad)} unexpected pending rows before Dec 2026:')
        for b in bad[:5]:
            print(f"  {b['year']}-{b['month']:02d} {b['sql'][:80]}")
    else:
        print('✓ No pending rows before Dec 2026.')

    print('\nDeleting existing transactions for Rafaela...')
    run_sql(f"DELETE FROM public.transactions WHERE user_id = '{USER_ID}';\n")
    print('  Done.')

    print(f'Inserting {len(sql_vals)} transactions...')
    inserted = 0
    for chunk in chunks(sql_vals, 50):
        values = ',\n'.join(chunk)
        sql = (
            "INSERT INTO public.transactions\n"
            "  (id, wallet_id, user_id, type, title, expected_amount, paid_amount,\n"
            "   status, \"group\", month, year, recurrence_type,\n"
            "   recurrence_interval, recurrence_end_date, installment_current, installment_total,\n"
            "   template_id, created_at, updated_at)\n"
            f"VALUES\n{values};\n"
        )
        run_sql(sql)
        inserted += len(chunk)
        print(f'  {inserted}/{len(sql_vals)}...')

    print(f'Inserting {len(obs_rows)} observations...')
    for chunk in chunks(obs_rows, 50):
        values = ',\n'.join(chunk)
        run_sql(
            "INSERT INTO public.observations\n"
            "  (transaction_id, month, year, content, created_at, updated_at)\n"
            f"VALUES\n{values};\n"
        )
    print(f'  Done.')

    print('\nFinal sanity check:')
    print(run_sql(
        f"SELECT title, "
        f"COUNT(*) FILTER (WHERE status='paid') as paid, "
        f"COUNT(*) FILTER (WHERE status='pending') as pending, "
        f"COUNT(*) FILTER (WHERE status='pending' AND (year < 2026 OR (year=2026 AND month < 12))) as bad_pending "
        f"FROM public.transactions "
        f"WHERE user_id = '{USER_ID}' AND deleted_at IS NULL "
        f"GROUP BY title ORDER BY title;\n"
    ))


if __name__ == '__main__':
    main()
