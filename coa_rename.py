"""스캔한 COA의 파일명을 '의뢰번호 품목명 공급사Batch번호.pdf'로 바꾼다."""
import csv
import json
import sys
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

import lims
from matching import Decision, decide, target_name

HERE = Path(__file__).resolve().parent
LOG = HERE / "rename_log.csv"


def make_reader():
    from rapidocr import RapidOCR
    import pypdfium2 as pdfium

    engine = RapidOCR(params={"Global.log_level": "error"})

    def read(path):
        lines = []
        pdf = pdfium.PdfDocument(path)
        try:
            for page in pdf:
                image = page.render(scale=200 / 72).to_pil().convert("RGB")
                lines += engine(image).txts or []
        finally:
            pdf.close()
        return lines

    return read


def find_scans(folder):
    done = set()
    if LOG.exists():
        with open(LOG, encoding="utf-8-sig", newline="") as f:
            done = {row["새 파일명"] for row in csv.DictReader(f)}
    return sorted(p for p in Path(folder).iterdir()
                  if p.is_file() and p.suffix.lower() == ".pdf" and p.name not in done
                  and time.time() - p.stat().st_mtime > 5)  # 스캔 저장 중인 파일 제외


def make_plan(files, records, read):
    plan = []
    for i, path in enumerate(files, 1):
        print(f"  [{i}/{len(files)}] {path.name}")
        try:
            decision = decide(read(path), records)
        except Exception as error:
            decision = Decision(None, f"파일을 읽지 못함: {error}")
        plan.append((path, decision))

    names = Counter(target_name(d.record).lower() for _, d in plan if d.record)
    checked = []
    for path, d in plan:
        if d.record:
            new = target_name(d.record)
            if names[new.lower()] > 1:
                d = Decision(None, f"같은 이름이 될 파일이 둘 이상: {new}")
            elif new != path.name and (path.parent / new).exists():
                d = Decision(None, f"같은 이름의 파일이 이미 있음: {new}")
        checked.append((path, d))
    return checked


def apply_plan(plan):
    is_new = not LOG.exists()
    count = 0
    with open(LOG, "a", encoding="utf-8-sig" if is_new else "utf-8", newline="") as f:
        out = csv.writer(f)
        if is_new:
            out.writerow(["일시", "폴더", "원래 파일명", "새 파일명", "판정 근거"])
        for path, d in plan:
            if not d.record:
                continue
            target = path.with_name(target_name(d.record))
            try:
                if target != path:
                    if target.exists():
                        raise FileExistsError("같은 이름의 파일이 이미 있음")
                    path.rename(target)
            except OSError as error:
                print(f"  변경 실패: {path.name} ({error})")
                continue
            out.writerow([datetime.now().isoformat(sep=" ", timespec="seconds"),
                          path.parent, path.name, target.name, d.note])
            f.flush()
            count += 1
    return count


def main():
    config = json.loads((HERE / "config.json").read_text(encoding="utf-8-sig"))
    if not config["lims_url"]:
        sys.exit("config.json의 lims_url에 LIMS 주소를 입력하세요.")
    folder = Path(config["scan_folder"])
    if not folder.is_dir():
        sys.exit(f"스캔 폴더가 없습니다: {folder}")
    files = find_scans(folder)
    if not files:
        sys.exit("처리할 새 PDF가 없습니다.")
    print(f"새 PDF {len(files)}개를 찾았습니다.")

    records = lims.collect(config, HERE / "lims_diag.txt")
    print("\nCOA를 읽는 중입니다.")
    plan = make_plan(files, records, make_reader())

    ready = [(p, d) for p, d in plan if d.record]
    print(f"\n=== 변경 예정 {len(ready)}건 ===")
    for path, d in ready:
        print(f"  {path.name}\n    -> {target_name(d.record)}  ({d.note})")
    print(f"\n=== 확인 필요 {len(plan) - len(ready)}건 (이름을 바꾸지 않음) ===")
    for path, d in plan:
        if not d.record:
            print(f"  {path.name}\n    {d.note}")

    if ready and input("\n변경 예정 파일의 이름을 바꿀까요? (y/N): ").strip().lower() == "y":
        print(f"{apply_plan(ready)}건을 변경했습니다. 기록: {LOG}")
    else:
        print("바뀐 파일은 없습니다.")


if __name__ == "__main__":
    main()
