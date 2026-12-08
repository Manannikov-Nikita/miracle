# %% [markdown]
# # Рынок квартир · закрытые сделки
#
# В учебной выборке одна строка соответствует одной синтетической продаже. Сначала проверим качество данных, затем сопоставим динамику цен, районы, площадь, транспорт, срок продажи и торг. Все суммы указаны в рублях. Выводы описывают только этот набор.
# %%
import csv
from collections import defaultdict
from pathlib import Path
from statistics import median, quantiles

district_filter = None
# Ядро Miracle может стартовать в корне проекта или рядом с ноутбуком.
project = next(p for p in (Path.cwd(), *Path.cwd().parents) if (p / 'data/apartments.csv').is_file())
with (project / 'data/apartments.csv').open(encoding='utf-8', newline='') as source:
    sales = [sale for sale in csv.DictReader(source) if district_filter is None or sale['district'] == district_filter]
for sale in sales:
    for key in ('rooms', 'walk_minutes', 'ask_rub', 'sale_rub', 'days_on_market'):
        sale[key] = int(sale[key])
    sale['area_m2'] = float(sale['area_m2'])
    sale['unit'] = sale['sale_rub'] / sale['area_m2']
    sale['discount'] = 100 * (1 - sale['sale_rub'] / sale['ask_rub'])
print(f'{len(sales):,} закрытых сделок'.replace(',', ' '))
# %% [markdown]
# ## Проверка качества
#
# Проверим уникальность сделки, положительные суммы и площадь. В генераторе цена сделки может совпадать с ценой предложения. Квартиры, которые ещё продаются, в выборку не входят.
# %%
assert len({s['sale_id'] for s in sales}) == len(sales)
assert all(s['area_m2'] > 0 and 0 < s['sale_rub'] <= s['ask_rub'] for s in sales)
assert all(s['days_on_market'] > 0 and s['district'] for s in sales)
print('Уникальные сделки, площади, суммы и сроки прошли проверку.')
# %% [markdown]
# ## Сверка с базой SQLite
#
# Откроем локальную базу в режиме чтения. Сверим объём и сумму сделок по двум независимым представлениям данных, затем получим число сделок для каждого района.
# %%
import sqlite3

with sqlite3.connect((project / 'data/apartments.sqlite').as_uri() + '?mode=ro', uri=True) as db:
    where = ' FROM apartments WHERE (? IS NULL OR district = ?)'
    params = (district_filter, district_filter)
    volume, total = db.execute('SELECT count(*), sum(sale_rub)' + where, params).fetchone()
    assert (volume, total) == (len(sales), sum(s['sale_rub'] for s in sales))
    for district, count in db.execute('SELECT district, count(*)' + where + ' GROUP BY district ORDER BY district', params):
        print(f'{district:14} {count:4d} сделок')
# %% [markdown]
# ## Стоимость метра во времени
#
# Считаем медиану индивидуальных цен за метр по месяцу регистрации сделки. Так одна большая квартира не получает больше веса, чем маленькая. Разница между первым и последним месяцем включает изменения состава выборки.
# %%
def grouped(key, value):
    groups = defaultdict(list)
    for sale in sales:
        groups[key(sale)].append(value(sale))
    return sorted((label, len(values), median(values)) for label, values in groups.items())

months = grouped(lambda s: s['month'], lambda s: s['unit'])
change = 100 * (months[-1][2] / months[0][2] - 1)
for month, count, price in months:
    print(f'{month}  {count:4d} сделок  {price:,.0f} ₽/м²'.replace(',', ' '))
print(f'От первого месяца к последнему: {change:+.1f}%')
# %% [markdown]
# ## География цен
#
# Упорядочим районы по медианной стоимости метра. Для интерпретации рядом с уровнем цены оставим число наблюдений. Маленькая группа чувствительнее к составу проданных объектов.
# %%
districts = sorted(grouped(lambda s: s['district'], lambda s: s['unit']), key=lambda row: -row[2])
for district, count, unit in districts:
    print(f'{district:14} {count:4d} сделок   {unit:,.0f} ₽/м²'.replace(',', ' '))
# %% [markdown]
# ## Бюджет покупки и комнатность
#
# Для бюджета покупателя возьмём полную цену сделки. У квартир с большим числом комнат может быть ниже цена метра и при этом значительно выше итоговая сумма.
# %%
rooms = grouped(lambda s: s['rooms'], lambda s: s['sale_rub'] / 1e6)
for room, count, budget in rooms:
    print(f'{room} комн.   {count:4d} сделок   {budget:5.2f} млн ₽')
# %% [markdown]
# ## Пешком до метро
#
# Разобьём поездки на три группы по времени пешком. Эти значения отражают совместное влияние района, состава квартир и доступности транспорта. Они не оценивают причинный эффект соседства с метро.
# %%
def distance(minutes):
    if minutes <= 8:
        return '01–08 мин'
    if minutes <= 16:
        return '09–16 мин'
    return '17–30 мин'

metro = grouped(lambda s: distance(s['walk_minutes']), lambda s: s['unit'])
for band, count, price in metro:
    print(f'{band}   {count:4d} сделок   {price:,.0f} ₽/м²'.replace(',', ' '))
# %% [markdown]
# ## Первичный и вторичный рынок
#
# Для каждого сегмента сравним сроки от размещения до продажи. Медиана меньше зависит от отдельных объявлений с очень долгой экспозицией.
# %%
markets = grouped(lambda s: s['market'], lambda s: s['days_on_market'])
for segment, count, days in markets:
    print(f'{segment:12} {count:4d} сделок   медиана {days:g} дн.')
# %% [markdown]
# ## Срок продажи и переговоры
#
# Торг равен разнице между первоначальной ценой и ценой продажи, делённой на первоначальную цену. Проверим, как меняется типичный торг в зависимости от продолжительности экспозиции.
# %%
def exposure(days):
    if days <= 30:
        return 'До 30 дней'
    if days <= 60:
        return '31–60 дней'
    return 'Более 60 дней'

discounts = grouped(lambda s: exposure(s['days_on_market']), lambda s: s['discount'])
order = ['До 30 дней', '31–60 дней', 'Более 60 дней']
discounts.sort(key=lambda row: order.index(row[0]))
for band, count, discount in discounts:
    print(f'{band:14} {count:4d} сделок   {discount:.2f}% торга')
# %% [markdown]
# ## Распределение бюджета и верхний хвост
#
# Найдём 10-й, 25-й, 50-й, 75-й и 90-й процентили. Укажем ID трёх самых дорогих сделок, чтобы их можно было проверить в CSV или SQL.
# %%
budgets = [s['sale_rub'] / 1e6 for s in sales]
cutoffs = quantiles(budgets, n=100, method='inclusive')
percentiles = [(f'P{p}', cutoffs[p - 1]) for p in (10, 25, 50, 75, 90)]
for label, amount in percentiles:
    print(f'{label}  {amount:6.2f} млн ₽')
for s in sorted(sales, key=lambda row: -row['sale_rub'])[:3]:
    print(f"{s['sale_id']}: {s['district']}, {s['area_m2']:g} м², {s['sale_rub'] / 1e6:.2f} млн ₽")
# %% [markdown]
# ## Выводы для сравнения объектов
#
# Для первичной оценки бюджета выберите район и комнатность. Уточните диапазон по фактическим сделкам, проверьте площадь и сегмент рынка. Для прогноза срока продажи понадобится выборка открытых и снятых объявлений.
# %%
print(f'Максимальная медиана цены метра: {districts[0][0]}, {districts[0][2]:,.0f} ₽/м²'.replace(',', ' '))
print(f'Половина сделок укладывается в бюджет до {median(budgets):.2f} млн ₽.')
print(f'Верхние 10% сделок начинаются около {cutoffs[89]:.2f} млн ₽.')
