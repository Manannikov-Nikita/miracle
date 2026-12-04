"""Create one editable example presentation. Run: python3 examples/workshop_presentation.py http://127.0.0.1:PORT"""

import argparse
import http.cookiejar
import json
import urllib.parse
import urllib.request
import uuid


INK = "#143A37"
GREEN = "#227E70"
COPPER = "#BA5C36"
PAPER = "#F5F1E6"
WHITE = "#FFFFFF"
MINT = "#D6ECE2"
MONTHS = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн"]
TOTAL = [34, 41, 46, 54, 63, 74]
DAYS = [9, 8, 8, 7, 6, 5]


def block(key, bounds, data):
    x, y, width, height = bounds
    return dict(id=key, type="artifact", position=dict(x=x, y=y),
                width=width, height=height, data=data)


def label(key, bounds, text, size, color=INK, family="sans", bold=False):
    return block(key, bounds, dict(kind="text", title=text, text=text,
                 textStyle=dict(fontSize=size, textColor=color, fontFamily=family, bold=bold)))


def panel(key, bounds, color, *children):
    frame = dict(background=color, cornerRadius=26, layout="free", padding=0,
                 gap=0, childIds=[child["id"] for child in children])
    return [block(key, bounds, dict(kind="frame", title="", frame=frame)), *children]


def grid(headings, rows):
    columns = [dict(id=f"c{i}", name=name, type="text" if i == 0 else "number")
               for i, name in enumerate(headings)]
    return dict(version=1, columns=columns, edits=[], rows=[
        dict(id=f"r{i}", values={column["id"]: value for column, value in zip(columns, row)})
        for i, row in enumerate(rows)])


def chart(key, bounds, title, headings, rows, kind="bar", horizontal=False):
    metrics = [f"c{i}" for i in range(1, len(headings))]
    colors = {json.dumps([metric, None, None], separators=(",", ":")): color
              for metric, color in zip(metrics, [GREEN, COPPER])}
    spec = dict(kind=kind, x="c0", y=metrics, legend=len(metrics) > 1,
                legendPosition="bottom", legendAlign="center", numberFormat="integer",
                showGrid=True, showLabels=len(metrics) == 1, seriesColors=colors,
                orientation="horizontal" if horizontal else "vertical")
    return block(key, bounds, dict(kind="table", view="chart", title=title,
                 titleFontSize=26, visualTable=grid(headings, rows), chart=spec))


def document():
    slides, nodes = [], []

    def slide(key, title, background, notes, contents):
        layout_grid = dict(columns=12, marginX=60, marginY=60, gutter=20,
                           rowStep=40, visible=False, snap=True)
        slides.append(dict(id=key, title=title, background=background, speakerNotes=notes, grid=layout_grid))
        nodes.extend(dict(node, slideId=key) for node in contents)

    slide("volume", "Ремонтов стало больше", INK,
          "Все данные в презентации синтетические. За шесть месяцев завершено 312 ремонтов. "
          "В июне мастерская выдала клиентам 74 устройства, в январе — 34.", [
        label("kicker", (60, 53, 1420, 62), "МАСТЕРСКАЯ   /   ЯНВАРЬ — ИЮНЬ", 27, MINT, "mono"),
        label("headline", (58, 140, 1480, 130), "В июне завершили вдвое больше ремонтов", 60, WHITE, bold=True),
        label("volume-caption", (62, 241, 1470, 62), "74 устройства в июне против 34 в январе", 35, MINT),
        *panel("total-panel", (60, 325, 492, 455), MINT,
               label("total", (93, 376, 410, 195), "312", 144, INK, "display", True),
               label("unit", (99, 580, 420, 110), "ремонтов завершено", 36)),
        *panel("volume-panel", (580, 325, 960, 455), WHITE,
               label("volume-chart-caption", (606, 343, 908, 60), "Завершённые ремонты по месяцам, шт.", 31, bold=True),
               chart("volume-chart", (606, 410, 908, 340), "Завершённые ремонты по месяцам",
                     ["Месяц", "Ремонты"], zip(MONTHS, TOTAL))),
        label("source", (66, 812, 1480, 54), "Синтетические данные ремонтной мастерской", 23, MINT),
    ])

    categories = ["Телефоны", "Ноутбуки", "Планшеты", "Консоли"]
    first = [44, 34, 26, 17]
    second = [74, 52, 41, 24]
    by_type = [a + b for a, b in zip(first, second)]
    slide("mix", "Что приносили в ремонт", PAPER,
          "Телефоны дали 118 из 312 ремонтов. Во втором квартале объём вырос по всем четырём видам устройств.", [
        label("mix-title", (62, 52, 1470, 100), "Что приносили в ремонт", 68, bold=True),
        label("mix-caption", (67, 174, 1450, 70), "Чаще всего ремонтировали телефоны — 118 за полгода.", 34),
        *panel("category-panel", (58, 300, 666, 505), WHITE,
               label("category-chart-caption", (85, 321, 610, 56), "За полугодие, шт.", 31, bold=True),
               chart("category-chart", (80, 384, 622, 394), "За полугодие, шт.",
                     ["Устройство", "Ремонты"], zip(categories, by_type), horizontal=True)),
        *panel("quarter-panel", (752, 300, 790, 505), WHITE,
               label("quarter-chart-caption", (779, 321, 735, 56), "По кварталам, шт.", 31, bold=True),
               chart("quarter-chart", (774, 384, 746, 394), "По кварталам, шт.",
                     ["Устройство", "I квартал", "II квартал"], zip(categories, first, second))),
    ])

    slide("time", "К июню ремонт занимал пять дней", MINT,
          "Срок измерен от приёмки устройства до готовности к выдаче. "
          "На графике показаны месячные медианы. В таблице приведены исходные месячные показатели.", [
        label("time-title", (62, 55, 1470, 120), "От приёмки до готовности", 66, bold=True),
        *panel("days-panel", (60, 212, 876, 608), WHITE,
               label("days-chart-caption", (88, 236, 810, 60), "Медианный срок ремонта, дни", 31, bold=True),
               chart("days-chart", (87, 304, 822, 484), "Медианный срок ремонта, дни",
                     ["Месяц", "Дни"], zip(MONTHS, DAYS), kind="line")),
        *panel("change-panel", (964, 212, 578, 213), INK,
               label("change", (994, 232, 510, 100), "9 → 5 дней", 64, WHITE, "display", True),
               label("change-caption", (999, 340, 508, 55), "с января по июнь", 27, MINT)),
        *panel("register-panel", (964, 450, 578, 370), WHITE,
               label("register-caption", (989, 466, 529, 52), "Журнал мастерской", 30, bold=True),
               block("register", (988, 527, 530, 276), dict(kind="table", view="table",
                     title="Журнал мастерской", titleFontSize=26,
                     visualTable=grid(["Месяц", "Ремонты, шт.", "Медиана, дни"], zip(MONTHS, TOTAL, DAYS))))),
    ])
    return dict(schemaVersion=1, kind="presentation", slides=slides, nodes=nodes, edges=[])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_url", help="Local Miracle HTTP origin")
    url = urllib.parse.urlsplit(parser.parse_args().base_url)
    if (url.scheme not in {"http", "https"} or url.hostname not in {"localhost", "127.0.0.1", "::1"}
            or url.username or url.password or url.path.strip("/") or url.query or url.fragment):
        parser.error("Provide a local Miracle origin, for example http://127.0.0.1:3000")
    origin = f"{url.scheme}://{url.netloc}"
    client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    with client.open(origin + "/api/session") as response:
        token = json.load(response)["csrfToken"]
    payload = dict(name="Мастерская • шесть месяцев", kind="presentation",
                   document=document(), mutationId=str(uuid.uuid4()))
    request = urllib.request.Request(origin + "/api/boards", data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json", "Origin": origin,
                                              "x-csrf-token": token}, method="POST")
    with client.open(request) as response:
        print(json.load(response)["id"])


if __name__ == "__main__":
    main()
