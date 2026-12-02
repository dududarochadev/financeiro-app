#!/usr/bin/env python3
"""
Migration v2: Gastos Mensais.xlsx → financeiro DB (recurring series)
User:    1798c87f-f65b-4f50-a497-3c97bccdfb50 (Rafaela Ribeiro)
Wallet:  53b4a216-a9f2-4e0a-b7e6-6b1f3eb26a2c (Pessoal)

Recurring items get:
  - One template row (expected_amount=0, status=pending)
  - Past occurrences with real values (status=paid, template_id=template.id)
  - Future occurrences with expected_amount=0, status=pending, template_id=template.id

Non-recurring items (Passagem RJ, AirBnb, Lava e Seca, etc.) stay as flat paid transactions.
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

TODAY = date.today()
FUTURE_MONTHS = 60  # generate up to 60 future months

MONTH_NAMES_PT = {
    'Janeiro': 1, 'Fevereiro': 2, 'Março': 3, 'Abril': 4,
    'Maio': 5, 'Junho': 6, 'Julho': 7, 'Agosto': 8,
    'Setembro': 9, 'Outubro': 10, 'Novembro': 11, 'Dezembro': 12,
}

# Items that should become recurring series
RECURRING_ITEMS = {
    # (item_name_normalized) → True
    'Fatura', 'Faculdade', 'Telefone - Claro', 'Telefone',
    'Renner', 'Apartamento - Aluguel', 'Condominio VG', 'Condominio',
    'Apartamento VG', 'Apartamento', 'IPTU', 'Vôlei',
    # Receitas
    'Salário', 'Locação', 'Outros',
}


def run_sql(sql: str):
    full_cmd = [
        'ssh', '-i', SSH_KEY, '-o', 'StrictHostKeyChecking=no', SSH_HOST,
        'docker exec -i sconapp-postgres psql -U sconapp -d financeiro'
    ]
    result = subprocess.run(full_cmd, input=sql.encode(), capture_output=True, timeout=30)
    if result.returncode != 0:
        print(f'[ERROR] {result.stderr.decode()}', file=sys.stderr)
        raise RuntimeError('SQL failed')
    return result.stdout.decode()


def parse_all_data(wb):
    """Parse both sheets, return dict keyed by (item_name, group, type) → {(month,year): amount}"""

    def collect_comments(ws):
        comments = {}
        for row in ws.iter_rows():
            for cell in row:
                if cell.comment:
                    text = cell.comment.text.strip()
                    if ':\n' in text:
                        text = text.split(':\n', 1)[1].strip()
                    if text:
                        comments[(cell.row, cell.column)] = text
        return comments

    # item_key → { (month, year): (amount, observation) }
    data = {}

    sheets = [
        ('2024-2025', build_col_map_2024_2025()),
        ('2026',      build_col_map_2026()),
    ]

    for sheet_name, col_to_my in sheets:
        ws = wb[sheet_name]
        comments = collect_comments(ws)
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

            item_name = labels[0]
            local = labels[1] if len(labels) > 1 else 'Outros'

            # Receitas group override
            if current_section == 'income':
                local = 'Entradas'

            key = (item_name, local, current_section)
            if key not in data:
                data[key] = {}

            for col_idx, (month, year) in col_to_my.items():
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
                # Only overwrite if not already set (2026 takes precedence for overlap months)
                data[key][(month, year)] = (round(val, 2), obs)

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


def next_month(month, year):
    if month == 12:
        return 1, year + 1
    return month + 1, year


def is_past_or_current(month, year):
    return (year, month) <= (TODAY.year, TODAY.month)


def chunks(lst, n):
    for i in range(0, len(lst), n):
        yield lst[i:i+n]


def main():
    print('Loading workbook...')
    wb = openpyxl.load_workbook(XLSX_PATH, data_only=True)
    all_data = parse_all_data(wb)

    print(f'Found {len(all_data)} unique items.')

    tx_rows = []    # (sql_values_string, tx_dict) — for transactions table
    obs_rows = []   # sql_values_string — for observations table

    for (item_name, group, tx_type), month_data in sorted(all_data.items()):
        is_recurring = item_name in RECURRING_ITEMS
        sorted_months = sorted(month_data.keys())

        if not sorted_months:
            continue

        if is_recurring:
            # --- TEMPLATE ROW (expected_amount=0, pending, no template_id) ---
            first_month, first_year = sorted_months[0]
            template_id = str(uuid.uuid4())
            # For "Fatura" items, include local in the title (e.g. "Fatura NuBank")
            display_name = f"{item_name} {group}" if item_name == 'Fatura' else item_name
            title = display_name.replace("'", "''")
            grp   = group.replace("'", "''")

            tx_rows.append((
                f"('{template_id}','{WALLET_ID}','{USER_ID}',"
                f"'{tx_type}','{title}',"
                f"0,NULL,"
                f"'pending','{grp}',"
                f"{first_month},{first_year},"
                f"'monthly',NULL,NULL,NULL,NULL,NULL,NOW(),NOW())",
                {'id': template_id, 'month': first_month, 'year': first_year, 'obs': None, 'is_template': True}
            ))

            # --- PAST OCCURRENCES from spreadsheet data ---
            for (month, year), (amount, obs) in sorted(month_data.items()):
                # Skip if this is the template month (already inserted above but as pending/0)
                # Actually we insert template as pending placeholder, then override first month below
                occ_id = str(uuid.uuid4())
                status = 'paid' if is_past_or_current(month, year) else 'pending'
                paid_amount = amount if status == 'paid' else 'NULL'
                paid_amount_sql = f"{paid_amount}" if paid_amount != 'NULL' else 'NULL'

                tx_rows.append((
                    f"('{occ_id}','{WALLET_ID}','{USER_ID}',"
                    f"'{tx_type}','{title}',"
                    f"{amount},{paid_amount_sql},"
                    f"'{status}','{grp}',"
                    f"{month},{year},"
                    f"'monthly',NULL,NULL,NULL,NULL,'{template_id}',NOW(),NOW())",
                    {'id': occ_id, 'month': month, 'year': year, 'obs': obs, 'is_template': False}
                ))

            # --- FUTURE OCCURRENCES (months not in spreadsheet, up to 60 from today+1) ---
            existing_months = set(month_data.keys())
            # Find the last month in spreadsheet data
            last_month, last_year = sorted_months[-1]
            fut_month, fut_year = next_month(last_month, last_year)

            for _ in range(FUTURE_MONTHS):
                if (fut_month, fut_year) not in existing_months:
                    fut_id = str(uuid.uuid4())
                    tx_rows.append((
                        f"('{fut_id}','{WALLET_ID}','{USER_ID}',"
                        f"'{tx_type}','{title}',"
                        f"0,NULL,"
                        f"'pending','{grp}',"
                        f"{fut_month},{fut_year},"
                        f"'monthly',NULL,NULL,NULL,NULL,'{template_id}',NOW(),NOW())",
                        {'id': fut_id, 'month': fut_month, 'year': fut_year, 'obs': None, 'is_template': False}
                    ))
                fut_month, fut_year = next_month(fut_month, fut_year)

        else:
            # --- FLAT TRANSACTIONS (non-recurring) ---
            for (month, year), (amount, obs) in month_data.items():
                flat_id = str(uuid.uuid4())
                display_name = f"{item_name} {group}" if item_name == 'Fatura' else item_name
                title = display_name.replace("'", "''")
                grp   = group.replace("'", "''")
                status = 'paid' if is_past_or_current(month, year) else 'pending'
                paid_sql = f"{amount}" if status == 'paid' else 'NULL'

                tx_rows.append((
                    f"('{flat_id}','{WALLET_ID}','{USER_ID}',"
                    f"'{tx_type}','{title}',"
                    f"{amount},{paid_sql},"
                    f"'{status}','{grp}',"
                    f"{month},{year},"
                    f"'none',NULL,NULL,NULL,NULL,NULL,NOW(),NOW())",
                    {'id': flat_id, 'month': month, 'year': year, 'obs': obs, 'is_template': False}
                ))

    # Collect observation rows
    for sql_val, meta in tx_rows:
        if meta.get('obs'):
            obs_text = meta['obs'].replace("'", "''")
            obs_rows.append(
                f"('{meta['id']}',{meta['month']},{meta['year']},'{obs_text}',NOW(),NOW())"
            )

    sql_vals = [r[0] for r in tx_rows]
    obs_count = len(obs_rows)
    print(f'Total rows to insert: {len(sql_vals)} transactions, {obs_count} observations.')

    # --- STEP 1: Delete existing data ---
    print('\nDeleting existing transactions for Rafaela...')
    run_sql(f"DELETE FROM public.transactions WHERE user_id = '{USER_ID}';\n")
    print('  Deleted.')

    # --- STEP 2: Insert transactions ---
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

    # --- STEP 3: Insert observations ---
    print(f'Inserting {obs_count} observations...')
    inserted_obs = 0
    for chunk in chunks(obs_rows, 50):
        values = ',\n'.join(chunk)
        sql = (
            "INSERT INTO public.observations\n"
            "  (transaction_id, month, year, content, created_at, updated_at)\n"
            f"VALUES\n{values};\n"
        )
        run_sql(sql)
        inserted_obs += len(chunk)
        print(f'  {inserted_obs}/{obs_count}...')

    print(f'\n✓ Done! {len(sql_vals)} transactions + {obs_count} observations.')

    # Quick sanity check
    print('\nSanity check:')
    result = run_sql(
        f"SELECT type, status, COUNT(*) FROM public.transactions "
        f"WHERE user_id = '{USER_ID}' GROUP BY type, status ORDER BY type, status;\n"
    )
    print(result)


if __name__ == '__main__':
    main()
