import pytest
from matching import Record, batch_found, decide, normalize, target_name

R = Record("Q24-001", "Edetate Disodium", "BCO-0118/24")


def found(batch, *lines):
    return batch_found(batch, [normalize(x) for x in lines])


@pytest.mark.parametrize("line", ["Batch No.: BCO-0118/24", "bco - 0118/24", "Lot BCO–0118/24."])
def test_exact(line):
    assert found("BCO-0118/24", line)


@pytest.mark.parametrize("line", ["Lot 1234567-1", "Lot 91234567", "Lot A-1234567", "Lot 123456.7"])
def test_part_of_longer_number_is_not_a_match(line):
    assert not found("1234567", line)


def test_short_batch_needs_label():
    assert not found("2024", "Date 2024")
    assert found("2024", "Lot No.", "2024")
    assert not found("-", "Lot -")


def test_ocr_confusion_is_only_suggested():
    d = decide(["Batch BCO-01I8/24"], [R])
    assert d.record is None and "Q24-001" in d.note


def test_item_name_breaks_tie():
    other = Record("Q24-002", "Sodium Chloride", R.batch_no)
    assert decide(["EDETATE DISODIUM", "Batch BCO-0118/24"], [R, other]).record == R
    assert decide(["Batch BCO-0118/24"], [R, other]).record is None


def test_same_material_requested_twice_is_not_guessed():
    again = Record("Q24-009", R.item_name, R.batch_no)
    assert decide(["Edetate Disodium", "Batch BCO-0118/24"], [R, again]).record is None


def test_confusable_twin_in_lims_is_not_guessed():
    twin = Record("Q24-003", "Other", "BCO-01I8/24")
    assert decide(["Batch BCO-0118/24"], [R, twin]).record is None


def test_filename():
    assert target_name(R) == "Q24-001 Edetate Disodium BCO-0118_24.pdf"
