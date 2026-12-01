# Background remover (runs in the visitor's browser)

- `isnet-q8.onnx`: IS-Net "general use" model from DIS (https://github.com/xuebinqin/DIS), Apache License 2.0, quantised to 8-bit with ONNX Runtime.
- `ort.wasm.min.js`, `ort-wasm-simd-threaded.*`: ONNX Runtime Web 1.22.0 (https://github.com/microsoft/onnxruntime), MIT License.

Used by the Site Builder's "Remove background" button (src/bgremove.js).
