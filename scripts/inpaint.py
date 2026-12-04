"""Run LaMa on a source image and the transparent area of a PNG mask."""

import io
import struct
import sys

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps


def open_png(data):
    with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
        if max(image.size) > 1536:
            raise ValueError("Unsupported input dimensions")
        return image.convert("RGBA")


def surrounding_square(mask, size):
    """Keep enough context around a fill selection for the model to blend it."""
    left, top, right, bottom = mask.getbbox()
    width, height = size
    length = min(max(256, 3 * max(right - left, bottom - top)), min(width, height))
    if right - left > length or bottom - top > length:
        return (0, 0, width, height)
    x = max(0, min(width - length, (left + right - length) // 2))
    y = max(0, min(height - length, (top + bottom - length) // 2))
    return (x, y, x + length, y + length)


def blend_expansion_edges(repaired, source, mask):
    """Blend the generated margin into a narrow reflection of the source edge."""
    left, top, right, bottom = ImageOps.invert(mask).getbbox()
    width, height = source.size
    x = np.arange(width)
    y = np.arange(height)
    outer_x = np.maximum(0, np.maximum(left - x, x - right + 1))
    outer_y = np.maximum(0, np.maximum(top - y, y - bottom + 1))
    distance = np.maximum(outer_x[None, :], outer_y[:, None])
    feather = max(4, min(28, min(right - left, bottom - top) // 28))
    blend = np.clip(1 - distance / feather, 0, 1)[..., None]
    mirror_x = np.clip(np.where(x < left, 2 * left - x - 1, np.where(x >= right, 2 * right - x - 1, x)), left, right - 1)
    mirror_y = np.clip(np.where(y < top, 2 * top - y - 1, np.where(y >= bottom, 2 * bottom - y - 1, y)), top, bottom - 1)
    reflected = np.asarray(source)[mirror_y[:, None], mirror_x[None, :]]
    merged = np.asarray(repaired) * (1 - blend) + reflected * blend
    return Image.fromarray(np.rint(merged).astype(np.uint8))


def inpaint(source, mask, model_path, mode):
    if source.size != mask.size:
        raise ValueError("The image and mask must have matching dimensions")
    mask = ImageOps.invert(mask.getchannel("A")).point(lambda alpha: 255 if alpha > 127 else 0)
    if not mask.getbbox() or not ImageOps.invert(mask).getbbox():
        raise ValueError("The mask needs both known and editable pixels")
    box = surrounding_square(mask, source.size) if mode == "fill" else (0, 0, *source.size)
    patch = source.convert("RGB").crop(box)
    patch_mask = mask.crop(box)
    size = (512, 512)
    pixels = np.asarray(patch.resize(size, Image.Resampling.LANCZOS), dtype=np.float32) / 255
    hole = np.asarray(patch_mask.resize(size, Image.Resampling.NEAREST), dtype=np.float32) / 255
    pixels = np.ascontiguousarray(np.moveaxis(pixels, -1, 0)[None])
    hole = hole[None, None]

    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(model_path, sess_options=options, providers=["CPUExecutionProvider"])
    image_input, mask_input = session.get_inputs()
    result = session.run(None, {image_input.name: pixels, mask_input.name: hole})[0]
    rgb = np.moveaxis(result[0], 0, -1)
    repaired = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))
    repaired = repaired.resize(patch.size, Image.Resampling.LANCZOS)
    if mode == "expand":
        repaired = blend_expansion_edges(repaired, patch, patch_mask)

    output = source.copy()
    output.paste(repaired, box, patch_mask)
    return output


def main():
    model_path, mode = sys.argv[1:]
    stream = sys.stdin.buffer
    image_length = struct.unpack("!I", stream.read(4))[0]
    source = open_png(stream.read(image_length))
    mask = open_png(stream.read())
    inpaint(source, mask, model_path, mode).save(sys.stdout.buffer, "PNG")


if __name__ == "__main__":
    main()
