#!/usr/bin/env python3
"""
Zaurbek.kz — 1С 8.3 (3 база) Excel (.xlsx) / CSV импорттау және біріктіру құралы.
Сыртқы кітапханасыз жұмыс істейді (тек Python 3 stdlib).

Базалар:
  --ip     1-база: ИП БАТЫРХАН (.xlsx немесе .csv)
  --too    2-база: ТОО «Electicity SHYM» (.xlsx немесе .csv)
  --store2 3-база: Екінші қойма/дүкен (.xlsx немесе .csv)

Ереже: Бірдей тауарлар (штрихкод / артикул / атауы) 1 карточкаға біріктіріліп,
қалдықтары ҚОСЫЛАДЫ (ip + too + store2). Әр базаның нақты қалдығы attrs.bases ішінде сақталады.

Қолдану үлгісі:
  python3 import-3bases.py --ip ip.xlsx --too too.xlsx --store2 store2.xlsx --out merged.json
  python3 import-3bases.py --ip ip.xlsx --too too.xlsx --store2 store2.xlsx --push --api https://api.zaurbek.kz --key "$ONEC_API_KEY"
"""
import argparse
import csv
import hashlib
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

BASE_PRIORITY = {'ip': 1, 'store2': 2, 'too': 3}
BASE_LABELS = {
    'ip': 'ИП БАТЫРХАН',
    'too': 'ТОО «Electicity SHYM»',
    'store2': 'Екінші қойма/дүкен',
}
BUILD_KEYWORDS = [
    'цемент', 'гипс', 'профиль', 'knauf', 'alinex', 'грунтовк',
    'штукатур', 'шпаклев', 'шпатл', 'клей', 'желім', 'саморез',
    'шуруп', 'плитк', 'краск', 'пена', 'көбік', 'құрылыс', 'строй', 'гофр',
]
HEAVY_RE = re.compile(
    r'цемент|гипсокартон|гкл|knauf|alinex|профиль|штукатур|шпаклев|шпатл|клей|желім|кирпич|арматур|пескобетон|қоспа',
    re.I,
)


def parse_number(v) -> float:
    if v is None:
        return 0.0
    s = str(v).strip().replace('\u00a0', '').replace(' ', '').replace(',', '.')
    s = re.sub(r'[^0-9.\-]', '', s)
    if not s or s in ('-', '.', '-.'):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def col_letters_to_idx(ref: str) -> int:
    m = re.match(r'^([A-Z]+)', ref or '')
    if not m:
        return 0
    idx = 0
    for ch in m.group(1):
        idx = idx * 26 + (ord(ch) - 64)
    return idx - 1


def read_xlsx_rows(path: Path) -> list[list[str]]:
    with zipfile.ZipFile(path, 'r') as z:
        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            root = ET.fromstring(z.read('xl/sharedStrings.xml'))
            ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
            for si in root.findall('s:si', ns):
                parts = [t.text or '' for t in si.findall('.//s:t', ns)]
                shared.append(''.join(parts))

        sheets = [n for n in z.namelist() if re.match(r'^xl/worksheets/sheet\d+\.xml$', n)]
        sheets.sort(key=lambda n: int(re.search(r'(\d+)\.xml$', n).group(1)))
        if not sheets:
            return []
        sroot = ET.fromstring(z.read(sheets[0]))
        ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
        rows = []
        for row in sroot.findall('.//s:sheetData/s:row', ns):
            cells = {}
            max_c = -1
            for c in row.findall('s:c', ns):
                ci = col_letters_to_idx(c.attrib.get('r', ''))
                if ci > max_c:
                    max_c = ci
                t = c.attrib.get('t', '')
                if t == 'inlineStr':
                    val = ''.join(x.text or '' for x in c.findall('.//s:t', ns))
                else:
                    v_el = c.find('s:v', ns)
                    raw = v_el.text if v_el is not None and v_el.text is not None else ''
                    if t == 's' and raw.isdigit() and int(raw) < len(shared):
                        val = shared[int(raw)]
                    else:
                        val = raw
                cells[ci] = str(val).strip()
            if max_c >= 0:
                arr = [cells.get(i, '') for i in range(max_c + 1)]
                if any(arr):
                    rows.append(arr)
        return rows


def read_csv_rows(path: Path) -> list[list[str]]:
    raw = path.read_bytes()
    text = None
    for enc in ('utf-8-sig', 'utf-8', 'cp1251'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = raw.decode('utf-8', errors='replace')
    sample = '\n'.join(text.splitlines()[:10])
    delim = ';' if sample.count(';') >= sample.count(',') else (',' if sample.count(',') >= sample.count('\t') else '\t')
    reader = csv.reader(text.splitlines(), delimiter=delim)
    return [[c.strip() for c in r] for r in reader if any(c.strip() for c in r)]


def read_table(path: Path) -> list[list[str]]:
    if path.suffix.lower() == '.xlsx':
        return read_xlsx_rows(path)
    return read_csv_rows(path)


def detect_columns(rows: list[list[str]]):
    header_idx = -1
    col_map = {}
    patterns = {
        'title': re.compile(r'наименован|номенклатур|тауар|атауы|товар|name|title', re.I),
        'article': re.compile(r'артикул|sku|арт\.?$', re.I),
        'code': re.compile(r'^код$|код\s*1с|code', re.I),
        'barcode': re.compile(r'штрих|barcode|ean', re.I),
        'unit': re.compile(r'ед\.?\s*изм|единиц|өлшем|unit', re.I),
        'costPrice': re.compile(r'закуп|себестоим|өзінд|приход|cost|вход', re.I),
        'price': re.compile(r'цена|рознич|баға|price|прайс', re.I),
        'stock': re.compile(r'остаток|количеств|қалдық|наличи|кол-во|stock|qty', re.I),
        'manufacturer': re.compile(r'производит|бренд|өндіруш|brand|vendor', re.I),
    }

    for idx, row in enumerate(rows[:25]):
        found = {}
        for ci, cell in enumerate(row):
            c = str(cell or '').strip()
            if not c:
                continue
            for field, rx in patterns.items():
                if field == 'price' and patterns['costPrice'].search(c):
                    continue
                if field not in found and rx.search(c):
                    found[field] = ci
        if 'title' in found and (len(found) >= 2 or 'price' in found or 'stock' in found):
            header_idx = idx
            col_map = found
            break

    if header_idx == -1:
        # Fallback: column 0 = title, 1 = price, 2 = stock
        return 0, {'title': 0, 'price': 1, 'stock': 2}
    return header_idx + 1, col_map


def norm_barcode(raw: str) -> str:
    d = re.sub(r'\D', '', str(raw or ''))
    return d if 8 <= len(d) <= 14 else ''


def norm_sku(raw: str) -> str:
    s = re.sub(r'\s+', '', str(raw or '').strip().upper())
    if not s or len(s) < 3:
        return ''
    if re.match(r'^(?:[А-ЯA-Z]{0,3}-?)?0{2,}\d+$', s):
        return ''
    return s


def norm_title_key(raw: str) -> str:
    s = str(raw or '').lower()
    s = re.sub(r'[×хx∗*]', 'x', s).replace(',', '.').replace('ё', 'е')
    for a, b in [('қ', 'к'), ('ғ', 'г'), ('ү', 'у'), ('ұ', 'у'), ('ә', 'а'), ('ө', 'о'), ('ң', 'н'), ('і', 'и'), ('һ', 'х')]:
        s = s.replace(a, b)
    s = re.sub(r'[^a-zа-я0-9.x]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def load_base_items(path: Path, base_key: str) -> list[dict]:
    rows = read_table(path)
    if not rows:
        return []
    start_idx, cols = detect_columns(rows)
    out = []
    for r in rows[start_idx:]:
        def get(field):
            ci = cols.get(field)
            return r[ci].strip() if ci is not None and ci < len(r) else ''

        title = get('title')
        if not title or re.match(r'^(итого|барлығы|всего|total)\b', title, re.I):
            continue
        low = title.lower()
        cat = 'build' if any(k in low for k in BUILD_KEYWORDS) else 'electro'
        article = get('article')
        code = get('code')
        out.append({
            'baseKey': base_key,
            'baseLabel': BASE_LABELS.get(base_key, base_key),
            'titleKk': title,
            'titleRu': title,
            'article': article,
            'sku': article or code,
            'barcode': get('barcode'),
            'unit': get('unit') or 'дана',
            'price': max(0, round(parse_number(get('price')))),
            'costPrice': max(0, round(parse_number(get('costPrice')))),
            'stock': max(0, round(parse_number(get('stock')))),
            'manufacturer': get('manufacturer'),
            'category': cat,
            'heavy': bool(HEAVY_RE.search(title)),
        })
    return out


def merge_across_bases(items: list[dict]):
    by_key = {}
    by_title = {}
    buckets = []

    for raw in items:
        title = raw['titleKk']
        tkey = norm_title_key(title)
        bc = norm_barcode(raw.get('barcode', ''))
        sku = norm_sku(raw.get('article') or raw.get('sku'))
        key = f'bc:{bc}' if bc else (f'sku:{sku}' if sku else f'title:{tkey}')

        b = by_key.get(key) or (by_title.get(tkey) if tkey else None)
        if b is None:
            b = {'key': key, 'tkey': tkey, 'entries': []}
            buckets.append(b)
            by_key[key] = b
            if tkey:
                by_title[tkey] = b
        elif key not in by_key:
            by_key[key] = b
        b['entries'].append(raw)

    merged = []
    dup_count = 0
    for b in buckets:
        entries = sorted(b['entries'], key=lambda e: BASE_PRIORITY.get(e['baseKey'], 9))
        if len(entries) > 1:
            dup_count += len(entries) - 1
        primary = entries[0]
        total_stock = 0
        picked_price = 0
        cost_num = 0
        cost_den = 0
        cost_sum = 0
        cost_cnt = 0
        bases_map = {}
        best_sku = ''
        best_bc = ''
        best_mfg = ''
        best_unit = 'дана'
        cat = primary['category']
        heavy = primary['heavy']

        for e in entries:
            st = max(0, int(e['stock']))
            pr = max(0, int(e['price']))
            cp = max(0, int(e['costPrice']))
            total_stock += st
            if not picked_price and pr > 0:
                picked_price = pr
            if cp > 0:
                cost_sum += cp
                cost_cnt += 1
                if st > 0:
                    cost_num += cp * st
                    cost_den += st
            if not best_sku and (e['article'] or e['sku']):
                best_sku = (e['article'] or e['sku']).strip()
            if not best_bc and e['barcode']:
                best_bc = norm_barcode(e['barcode'])
            if not best_mfg and e['manufacturer']:
                best_mfg = e['manufacturer'].strip()
            if e['unit'] and best_unit == 'дана':
                best_unit = e['unit'].strip()
            if e['category'] == 'build':
                cat = 'build'
            if e['heavy']:
                heavy = True

            bk = e['baseKey']
            prev = bases_map.get(bk)
            bases_map[bk] = {
                'label': e['baseLabel'],
                'stock': (prev['stock'] if prev else 0) + st,
                'price': pr or (prev['price'] if prev else 0),
                'costPrice': cp or (prev['costPrice'] if prev else 0),
                'sku': (e['article'] or e['sku'] or (prev['sku'] if prev else '')).strip(),
            }

        final_cost = round(cost_num / cost_den) if cost_den > 0 else (round(cost_sum / cost_cnt) if cost_cnt > 0 else 0)
        seller_id = 'ip' if ('ip' in bases_map or 'store2' in bases_map) else 'too'

        clean_sku = re.sub(r'[^A-Z0-9_-]', '', norm_sku(best_sku))
        if b['key'].startswith('sku:') and clean_sku and len(clean_sku) <= 32:
            pid = f'1C-{clean_sku}'
        else:
            pid = '1C-M-' + hashlib.sha1(b['key'].encode('utf-8')).hexdigest()[:12].upper()

        merged.append({
            'id': pid,
            'sku': best_sku or pid,
            'sellerId': seller_id,
            'category': cat,
            'titleKk': primary['titleKk'],
            'titleRu': primary['titleRu'],
            'price': picked_price,
            'costPrice': final_cost,
            'stock': total_stock,
            'unit': best_unit,
            'manufacturer': best_mfg,
            'heavy': heavy,
            'source': '1c',
            'attrs': {
                'barcode': best_bc or None,
                'mergedFrom': list(bases_map.keys()),
                'bases': bases_map,
            },
        })

    stats = {
        'rawRows': len(items),
        'uniqueProducts': len(merged),
        'mergedDuplicates': dup_count,
        'totalStock': sum(p['stock'] for p in merged),
    }
    return merged, stats


def push_to_api(products: list[dict], api_base: str, api_key: str, batch_size: int = 200):
    url = api_base.rstrip('/') + '/api/1c/sync/products'
    ok_total = 0
    fail_total = 0
    for i in range(0, len(products), batch_size):
        batch = products[i:i + batch_size]
        payload = json.dumps({'products': batch, 'batchInfo': f'excel-3base #{i // batch_size + 1}'}).encode('utf-8')
        req = urllib.request.Request(
            url,
            data=payload,
            method='POST',
            headers={'Content-Type': 'application/json', 'X-1C-Key': api_key},
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            res = json.loads(resp.read().decode('utf-8'))
            ok_total += int(res.get('count', 0))
            fail_total += int(res.get('failed', 0))
    return ok_total, fail_total


def main():
    ap = argparse.ArgumentParser(description='Merge 1–3 1C 8.3 Excel/CSV exports into unified Zaurbek cards with summed stock')
    ap.add_argument('--ip', help='1-база: ИП БАТЫРХАН (.xlsx / .csv)')
    ap.add_argument('--too', help='2-база: ТОО «Electicity SHYM» (.xlsx / .csv)')
    ap.add_argument('--store2', help='3-база: Екінші қойма/дүкен (.xlsx / .csv)')
    ap.add_argument('--out', help='Save merged JSON preview to file')
    ap.add_argument('--push', action='store_true', help='Push merged products to Zaurbek API')
    ap.add_argument('--api', default=os.environ.get('ZAURBEK_API_BASE', 'https://api.zaurbek.kz'))
    ap.add_argument('--key', default=os.environ.get('ONEC_API_KEY', ''))
    args = ap.parse_args()

    all_items = []
    for key_name, fpath in [('ip', args.ip), ('too', args.too), ('store2', args.store2)]:
        if not fpath:
            continue
        p = Path(fpath)
        if not p.exists():
            sys.exit(f'Файл табылмады: {fpath}')
        items = load_base_items(p, key_name)
        print(f'✓ [{key_name}] {BASE_LABELS[key_name]} ({p.name}): {len(items)} жол оқылды')
        all_items.extend(items)

    if not all_items:
        sys.exit('Кемі 1 файл көрсетіңіз (--ip / --too / --store2)')

    merged, stats = merge_across_bases(all_items)
    print(f"🔀 Біріктірілді: {stats['rawRows']} жол → {stats['uniqueProducts']} бірегей карточка ({stats['mergedDuplicates']} дубль біріктірілді, жалпы қалдық: {stats['totalStock']})")

    if args.out:
        Path(args.out).write_text(json.dumps({'stats': stats, 'products': merged}, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'💾 Сақталды: {args.out}')

    if args.push:
        if not args.key:
            sys.exit('API кілті жоқ (--key немесе ONEC_API_KEY)')
        ok, fail = push_to_api(merged, args.api, args.key)
        print(f'☁️ {args.api} серверіне жүктелді: {ok} сәтті, {fail} қате')


if __name__ == '__main__':
    main()
