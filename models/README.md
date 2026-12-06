# Models

`lama-int4-int8-r4.onnx` (36,931,151 bytes) is the object-removal model behind the Remove tool.

- What: LaMa (big-lama) for inpainting, with int4/int8 weights, so the download is 37 MB instead of 208 MB.
- From: `lama_int4_int8_r4.onnx` in https://huggingface.co/othytenk/lama-int4-int8 at commit b52ebb642126086fe3da1524a3b1d7629ae4c6a9. That is a quantized copy of https://huggingface.co/Carve/LaMa-ONNX, which comes from LaMa by Samsung AI: https://github.com/advimman/lama
- Licence: Apache-2.0.
- SHA-256: 4e3b78a253eb4abf21896811c928ffa91214b916e5d6ced24cecdd7999b4aaa1
- Inputs: `image` float32 [1,3,512,512] (RGB / 255) and `mask` float32 [1,1,512,512] (1 = fill). Output: `output` float32 [1,3,512,512], already 0–255.
