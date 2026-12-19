# Brute force from natten's reference CPU formulas (get_window_start / get_pb_start), position by position.
import torch, sys
sys.path.insert(0, '.')
from natten.functional import natten1dqkrpb, natten1dav, natten2dqkrpb, natten2dav
def win_start(i, L, K, N, d):
    if d <= 1:
        return max(i - N, 0) + (i + N >= L) * (L - i - N - 1)
    if i - N * d < 0: return i % d
    if i + N * d >= L:
        imodd = i % d; a = (L // d) * d; b = L - a
        if imodd < b: return L - b + imodd - 2 * N * d
        return a + imodd - K * d
    return i - N * d
def pb_start(i, L, K, N, d):
    if d <= 1:
        return N + (i < N) * (N - i) + (i + N >= L) * (L - i - 1 - N)
    if i - N * d < 0: return K - 1 - (i // d)
    if i + N * d >= L: return (L - i - 1) // d
    return N
torch.manual_seed(0); worst = 0.0
for L, K, d in [(17, 5, 1), (40, 5, 2), (64, 5, 4), (37, 5, 3), (9, 3, 1), (100, 5, 8)]:
    N = K // 2
    q, k, v = torch.randn(2, 3, L, 4), torch.randn(2, 3, L, 4), torch.randn(2, 3, L, 4)
    rpb = torch.randn(3, 2 * K - 1)
    A = natten1dqkrpb(q, k, rpb, K, d)
    ref = torch.zeros_like(A)
    for i in range(L):
        s, p = win_start(i, L, K, N, d), pb_start(i, L, K, N, d)
        for kk in range(K):
            ref[:, :, i, kk] = (q[:, :, i] * k[:, :, s + kk * d]).sum(-1) + rpb[:, p + kk]
    worst = max(worst, (A - ref).abs().max().item())
    P = torch.softmax(A, -1); O = natten1dav(P, v, K, d)
    refo = torch.zeros_like(O)
    for i in range(L):
        s = win_start(i, L, K, N, d)
        for kk in range(K): refo[:, :, i] += P[:, :, i, kk:kk + 1] * v[:, :, s + kk * d]
    worst = max(worst, (O - refo).abs().max().item())
# 2D, as All-In-One uses it: instruments x time, kernel 5, dilation 1
H, W, K = 5, 23, 5; N = K // 2
q, k, v = torch.randn(1, 2, H, W, 4), torch.randn(1, 2, H, W, 4), torch.randn(1, 2, H, W, 4)
rpb = torch.randn(2, 2 * K - 1, 2 * K - 1)
A = natten2dqkrpb(q, k, rpb, K, 1)
ref = torch.zeros_like(A)
for y in range(H):
    for x in range(W):
        sy, sx, py, px = win_start(y, H, K, N, 1), win_start(x, W, K, N, 1), pb_start(y, H, K, N, 1), pb_start(x, W, K, N, 1)
        for a in range(K):
            for b in range(K):
                ref[:, :, y, x, a * K + b] = (q[:, :, y, x] * k[:, :, sy + a, sx + b]).sum(-1) + rpb[:, py + a, px + b]
worst = max(worst, (A - ref).abs().max().item())
P = torch.softmax(A, -1); O = natten2dav(P, v, K, 1); refo = torch.zeros_like(O)
for y in range(H):
    for x in range(W):
        sy, sx = win_start(y, H, K, N, 1), win_start(x, W, K, N, 1)
        for a in range(K):
            for b in range(K): refo[:, :, y, x] += P[:, :, y, x, a * K + b:a * K + b + 1] * v[:, :, sy + a, sx + b]
worst = max(worst, (O - refo).abs().max().item())
print(f'largest difference from natten\'s reference formulas: {worst:.2e}', 'PASS' if worst < 1e-4 else 'FAIL')
