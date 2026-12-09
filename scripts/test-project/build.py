"""Build the apartment dataset and project documents in the current staging directory."""

import csv
import io
import json
import random
import re
import sqlite3
import sys
from contextlib import redirect_stdout
from pathlib import Path

# Use the same editable Miracle blocks as the workshop presentation example.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'examples'))
from workshop_presentation import INK, PAPER, GREEN, block, chart, grid, label, panel


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def dataset(size, seed, version, by_district):
    rng = random.Random(seed)
    levels = {'Центр': 316, 'Набережная': 280, 'Запад': 237, 'Север': 214, 'Юг': 199, 'Восток': 182}
    with Path('data/apartments.csv').open('w', encoding='utf-8', newline='') as source:
        writer = csv.writer(source, lineterminator='\n')
        writer.writerow(['sale_id', 'month', 'district', 'market', 'rooms', 'area_m2', 'walk_minutes',
                         'ask_rub', 'sale_rub', 'days_on_market'])
        for i in range(size):
            month = i % 18
            district = rng.choice(list(levels))
            if i < 2 * len(levels):
                # Guarantee that even the minimum-size project has observations for each district.
                district = list(levels)[i % len(levels)]
            rooms = rng.choices([1, 2, 3, 4], weights=[30, 42, 23, 5])[0]
            new = rng.random() < 0.34
            area = round(15 + 18 * rooms + rng.uniform(-5, 14), 1)
            walk = rng.randint(1, 30)
            unit = levels[district] * 1000 * (1 + 0.006 * month + 0.08 * new - 0.003 * walk)
            ask = round(unit * rng.uniform(.87, 1.18) * area / 1000) * 1000
            days = rng.randint(9, 75) + (0 if new else 11) + (rooms - 1) * 2
            discount = max(0, days * 0.00055 + rng.uniform(-.012, .015))
            sale = round(ask * (1 - discount) / 1000) * 1000
            writer.writerow([f'APT-{i + 1:06}', f'{2024 + month // 12}-{1 + month % 12:02}',
                             district, 'Первичный' if new else 'Вторичный', rooms, area, walk, ask, sale, days])
    with sqlite3.connect('data/apartments.sqlite') as db, Path('data/apartments.csv').open(encoding='utf-8', newline='') as source:
        db.execute('''CREATE TABLE apartments (
            sale_id TEXT PRIMARY KEY, month TEXT NOT NULL, district TEXT NOT NULL, market TEXT NOT NULL,
            rooms INTEGER NOT NULL, area_m2 REAL NOT NULL, walk_minutes INTEGER NOT NULL,
            ask_rub INTEGER NOT NULL, sale_rub INTEGER NOT NULL, days_on_market INTEGER NOT NULL
        )''')
        reader = csv.reader(source)
        next(reader)
        db.executemany('INSERT INTO apartments VALUES (?,?,?,?,?,?,?,?,?,?)', reader)
        db.execute('CREATE INDEX by_district_month ON apartments (district, month)')
        db.execute('CREATE TABLE miracle_fixture (version INTEGER, rows INTEGER, seed INTEGER, by_district INTEGER)')
        db.execute('INSERT INTO miracle_fixture VALUES (?, ?, ?, ?)', (version, size, seed, by_district))


def notebook(district=None):
    # The checked-in cell source is the single analysis used by all three document types.
    source = Path(__file__).with_name('apartments.py').read_text(encoding='utf-8')
    if district is not None:
        source = source.replace('district_filter = None', f'district_filter = {district!r}', 1)
        source = source.replace('Рынок квартир · закрытые сделки', f'{district} · закрытые сделки', 1)
    parts = re.split(r'^# %%([^\n]*)\n', source, flags=re.MULTILINE)
    cells, scope = [], {}
    count = 0
    for marker, body in zip(parts[1::2], parts[2::2]):
        if marker.strip() == '[markdown]':
            content = '\n'.join(line.removeprefix('#').removeprefix(' ') for line in body.rstrip().splitlines())
            cell = {'cell_type': 'markdown', 'source': content}
        else:
            count += 1
            stream = io.StringIO()
            with redirect_stdout(stream):
                exec(compile(body, 'apartments.ipynb', 'exec'), scope)
            cell = {'cell_type': 'code', 'source': body.rstrip(), 'execution_count': count,
                    'outputs': [{'output_type': 'stream', 'name': 'stdout', 'text': stream.getvalue()}]}
        cells.append({**cell, 'metadata': {}, 'id': f'analysis-{len(cells) + 1:02}'})
    name = f'Район · {district}' if district else 'apartments'
    write_json(f'notebooks/{name}.ipynb', {'nbformat': 4, 'nbformat_minor': 5, 'cells': cells, 'metadata': {
        'kernelspec': {'name': 'python3', 'display_name': 'Python 3', 'language': 'python'},
        'language_info': {'name': 'python'},
    }})
    return scope


def sections(a):
    def amounts(groups, scale=1):
        return [[str(name), round(value / scale, 2)] for name, _, value in groups]

    months, districts, rooms = a['months'], a['districts'], a['rooms']
    markets, metro, discounts = a['markets'], a['metro'], a['discounts']
    return [
        ('months', 'Динамика цены метра', 'Месяц', 'тыс. ₽/м²', amounts(months, 1000), 'line',
         f"За период с {months[0][0]} по {months[-1][0]} медианная цена метра изменилась на {a['change']:+.1f}%.",
         'Для каждого месяца берём медиану отношения цены сделки к площади квартиры.'),
        ('districts', 'Разброс цен по районам', 'Район', 'тыс. ₽/м²', amounts(districts, 1000), 'bar',
         f'{districts[0][0]} и {districts[-1][0]} различаются по медианной цене метра в {districts[0][2] / districts[-1][2]:.2f} раза.',
         'Состав квартир и доля первичного рынка могут различаться между районами.'),
        ('rooms', 'Бюджет покупки по комнатности', 'Комнат', 'млн ₽', amounts(rooms), 'bar',
         f'В категории «{rooms[0][0]} комн.» медианный бюджет составляет {rooms[0][2]:.2f} млн ₽.',
         'Здесь сравнивается полная сумма закрытой сделки, включая всю площадь квартиры.'),
        ('tail', 'Распределение цены покупки', 'Процентиль', 'млн ₽', [[p, round(v, 2)] for p, v in a['percentiles']], 'bar',
         f"Верхние 10% сделок начинаются около {a['cutoffs'][89]:.2f} млн ₽.",
         'Границы рассчитаны по всем сделкам с линейной интерполяцией между соседними наблюдениями.'),
        ('metro', 'Расстояние до метро', 'Пешком', 'тыс. ₽/м²', amounts(metro, 1000), 'bar',
         f'В ближайшей к метро группе медианная цена метра составляет {metro[0][2] / 1000:.1f} тыс. ₽.',
         'Время до метро указано в минутах пешком. На сравнение также влияет состав квартир в каждой группе.'),
        ('markets', 'Сроки продажи по сегментам', 'Рынок', 'дней', amounts(markets), 'bar',
         f'У группы «{markets[0][0]}» типичный срок продажи составляет {markets[0][2]:g} дней.',
         'Срок измеряется от размещения объявления до регистрации сделки. В выборке только проданные квартиры.'),
        ('discounts', 'Торг и срок экспозиции', 'Экспозиция', 'скидка, %', amounts(discounts), 'bar',
         f'У группы «{discounts[-1][0]}» медианный торг достигает {discounts[-1][2]:.2f}%.',
         'Скидка для одной сделки равна отношению разницы между первоначальной и конечной ценой к первоначальной цене.'),
    ]


def comparison(key, bounds, title, dimension, metric, values, kind):
    item = chart(key, bounds, title, [dimension, metric], values, kind)
    item['data']['chart'].update(numberFormat='decimal', showLabels=len(values) <= 6)
    return item


def board(title, chapters, count, detail):
    nodes = panel('header', (0, 0, 1395, 143), PAPER,
                  label('title', (25, 14, 1350, 69), title, 48, INK, bold=True),
                  label('source', (28, 89, 1340, 46), f'Синтетический рынок · {count} закрытых сделок · 18 месяцев', 25, INK))
    for i, (key, title, dim, metric, values, kind, conclusion, method) in enumerate(chapters):
        x, y = (i % 2) * 720, (i // 2) * 540 + 180
        nodes.extend([comparison(key, (x, y, 675, 340), title, dim, metric, values, kind),
                      block(key + '-note', (x, y + 355, 675, 145), {
                          'kind': 'note', 'title': 'Интерпретация', 'text': conclusion + '\n' + method})])
    index = len(chapters)
    title, headings, rows = detail
    bounds = ((index % 2) * 720, (index // 2) * 540 + 180, 675, 340)
    nodes.append(block('sample', bounds, {'kind': 'table', 'title': title, 'view': 'table',
                                         'visualTable': grid(headings, rows)}))
    return {'schemaVersion': 1, 'kind': 'board', 'nodes': nodes, 'edges': []}


def presentation(chapters, count, scope='Синтетические сделки'):
    slides, nodes = [], []
    for key, title, dim, metric, values, kind, conclusion, method in chapters:
        slides.append({'id': key, 'title': title, 'speakerNotes': method, 'background': PAPER})
        contents = [label(key + '-title', (60, 55, 1480, 106), title, 64, bold=True),
                    label(key + '-conclusion', (62, 175, 1470, 105), conclusion, 36, GREEN),
                    comparison(key + '-chart', (60, 295, 990, 483), title, dim, metric, values, kind),
                    block(key + '-table', (1085, 295, 445, 483), {'kind': 'table', 'title': 'Значения',
                          'view': 'table', 'visualTable': grid([dim, metric], values)}),
                    label(key + '-source', (62, 807, 1470, 58), f'{scope} · n = {count} · data/apartments.csv', 23, INK)]
        nodes.extend(dict(node, slideId=key) for node in contents)
    return {'schemaVersion': 1, 'kind': 'presentation', 'slides': slides, 'nodes': nodes, 'edges': []}


def largest_sales(analysis):
    expensive = sorted(analysis['sales'], key=lambda row: -row['sale_rub'])[:10]
    return ('Самые дорогие сделки', ['ID сделки', 'Цена, млн ₽', 'Срок, дней', 'Торг, %'],
            [[s['sale_id'], round(s['sale_rub'] / 1e6, 2), s['days_on_market'], round(s['discount'], 2)] for s in expensive])


def build(size, seed, version, by_district):
    for directory in ['data', 'exports', 'notebooks', 'boards', 'presentations', 'queries']:
        Path(directory).mkdir()
    dataset(size, seed, version, by_district)
    analysis = notebook()
    chapters = sections(analysis)
    geography = ('Состав выборки', ['Район', 'Сделок', 'Доля, %'],
                 [[name, n, round(100 * n / size, 1)] for name, n, _ in analysis['districts']])
    write_json('boards/Цены и география.board.json', board('Цены и география', chapters[:4], size, geography))
    write_json('boards/Условия сделки.board.json', board('Условия сделки', chapters[4:], size, largest_sales(analysis)))
    write_json('presentations/Рынок квартир.presentation.json', presentation(chapters, size))
    if by_district:
        for district, count, _ in analysis['districts']:
            local = notebook(district)
            # The cross-district comparison only belongs in the city overview.
            chapters = [chapter for chapter in sections(local) if chapter[0] != 'districts']
            title = f'Район · {district}'
            write_json(f'boards/{title}.board.json', board(title, chapters, count, largest_sales(local)))
            write_json(f'presentations/{title}.presentation.json', presentation(chapters, count, f'{district} · синтетические сделки'))
    queries = {
        '01-monthly': 'SELECT month, count(*) AS deals, round(median(sale_rub / area_m2)) AS rub_per_m2\nFROM apartments GROUP BY month ORDER BY month',
        '02-districts': 'SELECT district, count(*) AS deals, round(median(sale_rub / area_m2)) AS rub_per_m2\nFROM apartments GROUP BY district ORDER BY rub_per_m2 DESC',
        '03-budget': 'SELECT rooms, count(*) AS deals, round(median(sale_rub) / 1000000, 2) AS median_mln_rub\nFROM apartments GROUP BY rooms ORDER BY rooms',
        '04-exposure': 'SELECT market, count(*) AS deals, median(days_on_market) AS median_days,\n       round(median(100.0 * (ask_rub - sale_rub) / ask_rub), 2) AS discount_pct\nFROM apartments GROUP BY market ORDER BY market',
        '05-top-deals': 'SELECT sale_id, district, area_m2, sale_rub, round(sale_rub / area_m2) AS rub_per_m2\nFROM apartments ORDER BY sale_rub DESC, sale_id LIMIT 20',
    }
    for name, sql in queries.items():
        Path(f'queries/{name}.sql').write_text(sql + ';\n', encoding='utf-8')


if __name__ == '__main__':
    build(*map(int, sys.argv[1:]))
