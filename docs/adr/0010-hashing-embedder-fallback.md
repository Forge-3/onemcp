# ADR-0010: embedder haszujący jako fallback i słownik PL→EN w wyszukiwarce

- Status: zaakceptowana (2026-09-26) — uzupełnia ADR-0005 i otwartą decyzję F2 (reranker)

## Kontekst

ADR-0005 zakłada lokalny model ONNX `bge-small-en-v1.5`. Model trzeba pobrać (HF) i jest angielski, a nasi klienci pytają po polsku. Środowiska air-gapped i CI mogą nie mieć modelu.

## Decyzja

1. `EMBEDDINGS_PROVIDER=auto`: ONNX, gdy model jest dostępny, a w przeciwnym razie deterministyczny embedder haszujący (unigramy + trigramy znakowe, 384 wymiary).
2. Zapytania i dokumenty przechodzą analizę tekstu: diakrytyki, stop-words PL/EN, lekki stemming i **słownik PL→EN** (np. „kurs” → exchange rate). Wektor zapytania dla ONNX liczony jest z tekstu wzbogaconego o rozszerzenia.
3. Embeddingi zapisujemy z nazwą modelu; gateway używa zapisanych tylko przy zgodnym modelu (inaczej liczy w pamięci).
4. Reranker cross-encoder: **nie** w MVP. Eval (65 zapytań PL/EN): recall@5 = 1,00, recall@1 ≈ 0,88 na embedderze haszującym. Bramka CI: recall@5 ≥ 0,9.

## Konsekwencje

- (+) działa offline i w CI, polskie zapytania trafiają w angielski katalog bez LLM
- (−) słownik trzeba utrzymywać razem z katalogiem; ryzyko dopasowania eval do słownika — przy rozbudowie katalogu eval dopisują osoby spoza zespołu wyszukiwania
