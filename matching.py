"""COA 글자와 LIMS 의뢰 목록을 대조해 새 파일명을 정한다."""
import re
import unicodedata
from dataclasses import dataclass

ALNUM = "A-Z0-9가-힣"
LABEL = re.compile(r"LOT|BATCH|CHARGE|제조번호|배치|로트|B/N|L/N")
# OCR이 자주 혼동하는 글자. 자동 변경에는 쓰지 않고 후보 제시에만 쓴다.
CONFUSABLE = str.maketrans("OQDILSBZG", "000115826")


@dataclass(frozen=True)
class Record:
    request_no: str
    item_name: str
    batch_no: str


@dataclass(frozen=True)
class Decision:
    record: Record | None  # None이면 이름을 바꾸지 않는다
    note: str


def normalize(text):
    text = unicodedata.normalize("NFKC", text).upper()
    return re.sub(r"[‐‑‒–—−]", "-", text)


def squash(text):
    return re.sub(rf"[^{ALNUM}]", "", normalize(text))


def fold(text):
    return squash(text).translate(CONFUSABLE)


def batch_pattern(batch):
    parts = re.findall(rf"[{ALNUM}]+|[^{ALNUM}\s]", normalize(batch))
    body = " ?".join(re.escape(p) for p in parts)
    # 더 긴 번호의 일부(1234-1 속의 1234)는 일치로 보지 않는다.
    return re.compile(
        rf"(?<![{ALNUM}])(?<![{ALNUM}][-/_]){body}(?![{ALNUM}])(?![-/_.][{ALNUM}])"
    )


def batch_found(batch, lines):
    """lines는 normalize된 OCR 줄 목록."""
    key = squash(batch)
    if not key:
        return False
    weak = len(key) < 6 or not re.search(r"\d", key)
    pattern = batch_pattern(batch)
    for i, line in enumerate(lines):
        if pattern.search(line):
            # 짧은 번호는 우연히 같을 수 있어 Lot/Batch 표기가 가까이 있어야 한다.
            if not weak or LABEL.search(" ".join(lines[max(0, i - 3): i + 2])):
                return True
    return False


def name_found(name, text):
    parts = [name, *re.split(r"[()\[\]/,]", name)]
    return any(len(squash(p)) >= 4 and squash(p) in text for p in parts)


def describe(records):
    return " / ".join(f"{r.request_no} {r.item_name} {r.batch_no}" for r in records)


def decide(ocr_lines, records):
    lines = [normalize(x) for x in ocr_lines]
    text = squash("".join(lines))
    hits = [r for r in records if batch_found(r.batch_no, lines)]

    if not hits:
        folded = [fold(x) for x in lines]
        near = [r for r in records
                if len(fold(r.batch_no)) >= 6 and any(fold(r.batch_no) in x for x in folded)]
        if near:
            return Decision(None, "비슷한 Batch번호만 있음: " + describe(near))
        return Decision(None, "LIMS 목록의 Batch번호를 COA에서 찾지 못함")

    named = [r for r in hits if name_found(r.item_name, text)]
    chosen = hits if len(hits) == 1 else named
    if len(chosen) != 1:
        return Decision(None, "해당하는 의뢰가 여러 건: " + describe(hits))

    record = chosen[0]
    twins = [r for r in records if fold(r.batch_no) == fold(record.batch_no)
             and squash(r.batch_no) != squash(record.batch_no)]
    if twins:
        return Decision(None, "혼동하기 쉬운 Batch번호가 있음: " + describe([record, *twins]))
    return Decision(record, "Batch번호·품목명 일치" if named else "Batch번호 일치, 품목명은 COA에서 확인 안 됨")


def target_name(record):
    name = f"{record.request_no} {record.item_name} {record.batch_no}"
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name)
    return re.sub(r"\s+", " ", name).strip()[:180].rstrip(". ") + ".pdf"
