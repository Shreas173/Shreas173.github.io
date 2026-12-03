---
title: How to write a web note
course: TEMPLATE
summary: Copy this file to start a new note. It shows every feature the site supports.
tags: [template, how-to]
---

Files starting with `_` are drafts: they don't appear in the library. Preview this one at
`/note.html?draft=notes/_template.md`. To publish a note, save it as `notes/math/<name>.md`
or `notes/cs/<name>.md` and push.

## Math

Inline math uses single dollars: the map $T : V \to W$ is linear when
$T(\alpha u + v) = \alpha T(u) + T(v)$ for all $u, v \in V$ and $\alpha \in \R$.
A price like $5 stays plain text.

Display math goes on its own lines between double dollars:

$$
\sum_{k=1}^{n} k^2 = \frac{n(n+1)(2n+1)}{6}
$$

`\[ ... \]` and `\( ... \)` work too. Shortcuts `\R \N \Z \Q \C \F`, `\abs{x}`, `\norm{v}` and `\set{x}`
are built in, and `\newcommand` in one block carries through the rest of the note.

$$
\newcommand{\inner}[2]{\langle #1, #2 \rangle}
\inner{u}{v} = \norm{u}\,\norm{v} \cos\theta
$$

Later blocks can reuse it: $\inner{v}{v} = \norm{v}^2$.

## Callouts

> [!definition] Linear independence
> Vectors $v_1, \dots, v_n$ are linearly independent if $\sum c_i v_i = 0$ forces every $c_i = 0$.

> [!theorem] Rank–nullity
> For a linear map $T : V \to W$ with $V$ finite-dimensional,
> $$\dim V = \operatorname{rank} T + \operatorname{nullity} T.$$

> [!proof]
> Extend a basis of $\ker T$ to a basis of $V$; the images of the added vectors form a basis of $\operatorname{im} T$.

> [!example]
> The projection $(x, y, z) \mapsto (x, y, 0)$ has rank 2 and nullity 1.

> [!note]
> Other kinds: lemma, proposition, corollary, claim, solution, exercise, algorithm, remark, tip, important, warning, caution.

> [!warning]
> Rank–nullity needs $V$ to be finite-dimensional.

## Code

```python
def gcd(a: int, b: int) -> int:
    """Euclid's algorithm."""
    while b:
        a, b = b, a % b
    return a
```

```c
int binary_search(const int *xs, int n, int target) {
    int lo = 0, hi = n - 1;
    while (lo <= hi) {
        int mid = lo + (hi - lo) / 2;
        if (xs[mid] == target) return mid;
        if (xs[mid] < target) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
}
```

### Tables and lists

| Algorithm     | Best         | Worst         |
|---------------|--------------|---------------|
| Merge sort    | $O(n\log n)$ | $O(n\log n)$  |
| Quick sort    | $O(n\log n)$ | $O(n^2)$      |
| Insertion     | $O(n)$       | $O(n^2)$      |

1. Numbered lists work.
2. So do **bold**, *italics*, `inline code` and [links](https://en.wikipedia.org/wiki/Linear_map).

- [x] Task lists too.
- [ ] Images: put them next to the note and link with `![alt text](picture.png)`.
