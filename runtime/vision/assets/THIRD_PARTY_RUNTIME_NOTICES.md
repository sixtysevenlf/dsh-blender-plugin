# Third-Party Runtime Notices / 第三方运行时通知

> 人工复核（MANUAL REVIEW REQUIRED）：本文件由固定 runtime catalog / lock 自动生成，发布前必须人工复核许可、版本、链接与商标/条款表述；它不是最终法律结论，也不代替用户接受任何第三方条款。
> Manual review required: generated from the pinned runtime catalog/locks; verify licenses, versions and links before release. This is not a legal conclusion and does not accept third-party terms on behalf of the user.

The plugin package ships only code, JSON locks, documentation and notice metadata — no ONNX Runtime/NVIDIA/DirectML wheels, native DLLs, GPU drivers or model weights.

## CPU

- Target: `cpu`
- Support level: `verified`
- Provider: `CPUExecutionProvider`
- Direct ORT package: `onnxruntime==1.30.0`
- Direct ORT license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE
- Direct OpenCV package (required top-level, self-contained): `opencv-python-headless==5.1.0.95` — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- Self-contained managed venv: cv2 `opencv-python-headless==5.1.0.95` + locked NumPy 2.4.6 + target ORT `onnxruntime==1.30.0`
- Lock files: `cpu.json`
- Locked compressed download (largest platform lock): 688186042 bytes (~0.64 GiB)
- Platforms: win32-x64, win32-arm64, linux-x64, linux-arm64, darwin-arm64
- Includes proprietary components: false
- Prerequisites / boundaries:
  - Self-contained managed venv: onnxruntime 1.30.0 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels; no GPU/driver required
  - Supported Python 3.11-3.13; macOS 15+ arm64 only (macOS 14 and older are unsupported; no macOS x64 wheel)

### Packages and wheel licenses

- `onnxruntime==1.30.0` (direct) — license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE — source: https://pypi.org/project/onnxruntime/1.30.0/
- `opencv-python-headless==5.1.0.95` (direct) — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- `flatbuffers==26.12.11` — license: Apache-2.0 — https://github.com/google/flatbuffers/blob/master/LICENSE — source: https://pypi.org/project/flatbuffers/26.12.11/
- `numpy==2.4.6` — license: BSD-3-Clause — https://numpy.org/doc/stable/license.html — source: https://pypi.org/project/numpy/2.4.6/
- `packaging==26.4` — license: Apache-2.0 OR BSD-2-Clause — https://github.com/pypa/packaging/blob/main/LICENSE — source: https://pypi.org/project/packaging/26.4/
- `protobuf==7.37.1` — license: BSD-3-Clause — https://github.com/protocolbuffers/protobuf/blob/main/LICENSE — source: https://pypi.org/project/protobuf/7.37.1/

### Target-specific license terms / 条款说明

- ONNX Runtime (`onnxruntime==1.30.0`) is MIT-licensed. `opencv-python-headless==5.1.0.95` is a separate direct package under Apache-2.0 (OpenCV license: https://github.com/opencv/opencv/blob/5.x/LICENSE); NumPy and the remaining transitive Python dependencies keep their own licenses listed above (numpy BSD-3-Clause, flatbuffers Apache-2.0, packaging Apache-2.0 OR BSD-2-Clause, protobuf BSD-3-Clause).
- Self-contained managed venv includes cv2 5.1.0.95/NumPy/target ORT; no GPU driver, CUDA, cuDNN or proprietary runtime component is part of the CPU target.

## CUDA (Windows x64 / Linux x86_64 NVIDIA)

- Target: `cuda`
- Support level: `verified`
- Provider: `CUDAExecutionProvider`
- Direct ORT package: `onnxruntime-gpu[cuda,cudnn]==1.30.0`
- Direct ORT license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE
- Direct OpenCV package (required top-level, self-contained): `opencv-python-headless==5.1.0.95` — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- Self-contained managed venv: cv2 `opencv-python-headless==5.1.0.95` + locked NumPy 2.4.6 + target ORT `onnxruntime-gpu==1.30.0`
- Lock files: `cuda-windows-x64.json`, `cuda-linux-x86_64.json`
- Locked compressed download (largest platform lock): 2106130916 bytes (~1.96 GiB)
- Platforms: win32-x64, linux-x64
- Includes proprietary components: true
- Proprietary components: NVIDIA CUDA runtime/nvrtc/cufft/curand/cuBLAS/nvjitlink libraries (independent NVIDIA licenses); NVIDIA cuDNN 9.x (nvidia-cudnn-cu13; independent NVIDIA license, no SPDX declared)
- Prerequisites / boundaries:
  - Self-contained managed venv: onnxruntime-gpu 1.30.0 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels
  - NVIDIA CUDA 13.x runtime libraries via locked nvidia-* wheels
  - cuDNN 9.x compatible (nvidia-cudnn-cu13 locked)
  - NVIDIA driver matching CUDA 13.x (R580+ branch; verify against NVIDIA compatibility table)
  - Does not include the GPU driver or TensorRT SDK

### Packages and wheel licenses

- `onnxruntime-gpu[cuda,cudnn]==1.30.0` (direct) — license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE — source: https://pypi.org/project/onnxruntime-gpu/1.30.0/
- `opencv-python-headless==5.1.0.95` (direct) — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- `flatbuffers==26.12.11` — license: Apache-2.0 — https://github.com/google/flatbuffers/blob/master/LICENSE — source: https://pypi.org/project/flatbuffers/26.12.11/
- `numpy==2.4.6` — license: BSD-3-Clause — https://numpy.org/doc/stable/license.html — source: https://pypi.org/project/numpy/2.4.6/
- `nvidia-cublas==13.11.0.59` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-cublas/13.11.0.59/
- `nvidia-cuda-nvrtc==13.5.79` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-cuda-nvrtc/13.5.79/
- `nvidia-cuda-runtime==13.5.76` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-cuda-runtime/13.5.76/
- `nvidia-cudnn-cu13==9.29.0.40` [proprietary] — license: NVIDIA proprietary license (no SPDX declared for cuDNN/cuDNN metadata) — https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html — source: https://pypi.org/project/nvidia-cudnn-cu13/9.29.0.40/
- `nvidia-cufft==12.5.0.65` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-cufft/12.5.0.65/
- `nvidia-curand==10.4.5.76` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-curand/10.4.5.76/
- `nvidia-nvjitlink==13.5.79` [proprietary] — license: NVIDIA proprietary license (no SPDX declared in package metadata) — https://docs.nvidia.com/cuda/eula/index.html — source: https://pypi.org/project/nvidia-nvjitlink/13.5.79/
- `packaging==26.4` — license: Apache-2.0 OR BSD-2-Clause — https://github.com/pypa/packaging/blob/main/LICENSE — source: https://pypi.org/project/packaging/26.4/
- `protobuf==7.37.1` — license: BSD-3-Clause — https://github.com/protocolbuffers/protobuf/blob/main/LICENSE — source: https://pypi.org/project/protobuf/7.37.1/

### Target-specific license terms / 条款说明

- ONNX Runtime (`onnxruntime-gpu[cuda,cudnn]==1.30.0`) is MIT-licensed, while `opencv-python-headless==5.1.0.95` is a separate direct package under Apache-2.0 (https://github.com/opencv/opencv/blob/5.x/LICENSE); the NVIDIA CUDA/cuDNN runtime libraries are separate proprietary components under their own terms and are not MIT.
- NVIDIA CUDA Toolkit EULA: https://docs.nvidia.com/cuda/eula/index.html
- NVIDIA cuDNN SLA/EULA: https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html
- cuDNN metadata note: nvidia-cudnn-cu13 package metadata has no SPDX declared (SPDX metadata is empty / no SPDX declared); this notice does not invent an SPDX identifier and points to the NVIDIA cuDNN SLA/EULA instead.
- CUDA 13.x / cuDNN 9.x compatibility and the matching NVIDIA driver are user prerequisites; the plugin does not bundle, download or install GPU drivers or TensorRT SDK, and does not accept NVIDIA terms for the user.
- Supported only on Windows x64 and Linux x86_64 with compatible NVIDIA hardware; no AMD/Intel/ARM GPU promise is made.

## DirectML (Windows x64 AMD/DX12 candidate)

- Target: `directml`
- Support level: `candidate`
- Provider: `DmlExecutionProvider`
- Direct ORT package: `onnxruntime-directml==1.24.4`
- Direct ORT license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE
- Direct OpenCV package (required top-level, self-contained): `opencv-python-headless==5.1.0.95` — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- Self-contained managed venv: cv2 `opencv-python-headless==5.1.0.95` + locked NumPy 2.4.6 + target ORT `onnxruntime-directml==1.24.4`
- Lock files: `directml-windows-x64.json`
- Locked compressed download (largest platform lock): 167556356 bytes (~0.16 GiB)
- Platforms: win32-x64
- Includes proprietary components: true
- Proprietary components: DirectML.dll / sustained engineering component (Microsoft proprietary)
- Prerequisites / boundaries:
  - Self-contained managed venv: onnxruntime-directml 1.24.4 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels
  - Windows x64 AMD/DX12 candidate; unverified on AMD hardware (candidate, not ready/verified)
  - Includes DirectML.dll / sustained engineering component via onnxruntime-directml 1.24.4
  - Requires Windows 10 1903+ with a DX12 capable GPU; no AMD validation record yet

### Packages and wheel licenses

- `onnxruntime-directml==1.24.4` (direct) — license: MIT — https://github.com/microsoft/onnxruntime/blob/main/LICENSE — source: https://pypi.org/project/onnxruntime-directml/1.24.4/
- `opencv-python-headless==5.1.0.95` (direct) — license: Apache-2.0 — https://github.com/opencv/opencv/blob/5.x/LICENSE — source: https://pypi.org/project/opencv-python-headless/5.1.0.95/
- `flatbuffers==26.12.11` — license: Apache-2.0 — https://github.com/google/flatbuffers/blob/master/LICENSE — source: https://pypi.org/project/flatbuffers/26.12.11/
- `mpmath==1.3.0` — license: BSD-3-Clause — https://github.com/mpmath/mpmath/blob/master/LICENSE — source: https://pypi.org/project/mpmath/1.3.0/
- `numpy==2.4.6` — license: BSD-3-Clause — https://numpy.org/doc/stable/license.html — source: https://pypi.org/project/numpy/2.4.6/
- `packaging==26.4` — license: Apache-2.0 OR BSD-2-Clause — https://github.com/pypa/packaging/blob/main/LICENSE — source: https://pypi.org/project/packaging/26.4/
- `protobuf==7.37.1` — license: BSD-3-Clause — https://github.com/protocolbuffers/protobuf/blob/main/LICENSE — source: https://pypi.org/project/protobuf/7.37.1/
- `sympy==1.14.0` — license: BSD-3-Clause — https://github.com/sympy/sympy/blob/master/LICENSE — source: https://pypi.org/project/sympy/1.14.0/

### Target-specific license terms / 条款说明

- ONNX Runtime (`onnxruntime-directml==1.24.4`) is MIT-licensed, while `opencv-python-headless==5.1.0.95` is a separate direct package under Apache-2.0 (https://github.com/opencv/opencv/blob/5.x/LICENSE). The bundled DirectML.dll / sustained engineering component is a Microsoft proprietary component under Microsoft terms; it is not covered by ONNX Runtime MIT.
- Support level is candidate only: AMD/DX12 hardware validation is unverified; the installable experimental candidate must not be shown as ready/verified for AMD hardware until real AMD hardware evidence exists.
- Windows x64 with DirectX 12 is required; no ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU managed target is offered.

## Manual review checklist / 人工复核项

- [ ] Verify every version, official source URL, wheel hash and license link against the lock files.
- [ ] Confirm NVIDIA/CUDA/cuDNN and DirectML proprietary terms are not described as MIT and cuDNN has no invented SPDX identifier.
- [ ] Confirm no wheel, DLL, driver or model weight is published in the npm/extension artifact.
- [ ] Confirm DirectML remains candidate/unverified on AMD until real AMD evidence is recorded.
