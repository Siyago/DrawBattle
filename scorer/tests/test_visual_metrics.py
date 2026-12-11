import numpy as np

from scorer.app import (
    composition_similarity,
    edge_similarity,
    foreground_mask,
    shape_similarity,
)


def test_identical_masks_score_perfectly():
    mask = np.zeros((128, 128), dtype=np.uint8)
    import cv2
    cv2.circle(mask, (64, 64), 28, 255, -1)
    assert edge_similarity(mask, mask) == 1.0
    assert shape_similarity(mask, mask) > 0.99
    assert composition_similarity(mask, mask) == 1.0


def test_different_shapes_are_not_perfect_matches():
    import cv2
    circle = np.zeros((128, 128), dtype=np.uint8)
    square = np.zeros((128, 128), dtype=np.uint8)
    cv2.circle(circle, (64, 64), 28, 255, -1)
    cv2.rectangle(square, (36, 36), (92, 92), 255, -1)
    assert edge_similarity(circle, square) < 1.0
    assert shape_similarity(circle, square) < 0.99


def test_foreground_mask_detects_dark_drawing_on_white_canvas():
    image = np.full((128, 128, 3), 255, dtype=np.uint8)
    import cv2
    cv2.line(image, (20, 20), (105, 105), (0, 0, 0), 5)
    mask = foreground_mask(image)
    assert np.count_nonzero(mask) > 100
    assert np.count_nonzero(mask) < mask.size / 2
