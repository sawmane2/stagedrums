"""Pure-PyTorch stand-in for the four natten (<=0.17) functions All-In-One imports.

natten ships CUDA kernels and a C++ CPU build tied to specific torch versions; its current release has
also renamed these functions. The operation itself is simple — attention over each position's K nearest
neighbours, clamped at the edges, with a learned bias per relative offset — so it is written here in
plain torch and checked against natten's reference window formulas.
"""
from . import functional  # noqa: F401
