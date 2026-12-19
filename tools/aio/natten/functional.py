import torch
from functools import lru_cache

@lru_cache(maxsize=256)
def _index(L, K, d):
    """Neighbour indices (L,K) and relative-position-bias indices (L,K) for a length-L axis.

    natten's windows live inside each dilation residue class: position i belongs to class i % d at
    index i // d. Within its class the window is K long, centred on i, and slid inward at the edges so
    it is always full — never zero-padded. The bias index is the neighbour's offset from i, in class
    units, shifted by K-1."""
    i = torch.arange(L)
    g, m = i % d, i // d
    Lg = (L - 1 - g) // d + 1
    start = torch.clamp(m - K // 2, min=0)
    start = torch.minimum(start, Lg - K).clamp(min=0)
    k = torch.arange(K)
    jm = start[:, None] + k[None, :]
    idx = g[:, None] + jm * d
    bidx = jm - m[:, None] + (K - 1)
    return idx, bidx

def natten1dqkrpb(query, key, rpb, kernel_size, dilation):
    L = query.shape[2]
    idx, bidx = _index(L, kernel_size, dilation)
    idx, bidx = idx.to(query.device), bidx.to(query.device)
    attn = torch.einsum('bhld,bhlkd->bhlk', query, key[:, :, idx, :])
    if rpb is not None: attn = attn + rpb[:, bidx].unsqueeze(0)
    return attn

def natten1dav(attn, value, kernel_size, dilation):
    L = value.shape[2]
    idx, _ = _index(L, kernel_size, dilation)
    return torch.einsum('bhlk,bhlkd->bhld', attn, value[:, :, idx.to(value.device), :])

def natten2dqkrpb(query, key, rpb, kernel_size, dilation):
    B, h, H, W, _ = query.shape
    K = kernel_size
    iH, bH = _index(H, K, dilation); iW, bW = _index(W, K, dilation)
    kn = key[:, :, iH[:, None, :, None], iW[None, :, None, :], :]          # B h H W K K d
    attn = torch.einsum('bhxyd,bhxyijd->bhxyij', query, kn)
    if rpb is not None: attn = attn + rpb[:, bH[:, None, :, None], bW[None, :, None, :]].unsqueeze(0)
    return attn.reshape(B, h, H, W, K * K)

def natten2dav(attn, value, kernel_size, dilation):
    B, h, H, W, _ = value.shape
    K = kernel_size
    iH, _ = _index(H, K, dilation); iW, _ = _index(W, K, dilation)
    vn = value[:, :, iH[:, None, :, None], iW[None, :, None, :], :]
    return torch.einsum('bhxyij,bhxyijd->bhxyd', attn.reshape(B, h, H, W, K, K), vn)
