# Walidacja B2B (OMCP-1401)

Stan na 2026-09-30: brak listy kontaktów od foundera i brak przeprowadzonych rozmów. Materiały poniżej są gotowe do użycia. **Bramka B0 nie przechodzi: 0 firm z potwierdzonym bólem i budżetem, 0 zgód na pilot.** To brak dowodów, nie wynik odmów. Dalsze wdrażanie F14 wymaga wyników rozmów zgodnie z TASKS.md.

## Kandydaci do rozmów

Lista powstała z publicznych źródeł firm, sprawdzonych 2026-09-30. Dopasowanie jest hipotezą. Liczba pracowników, stosowanie MCP, problemy bezpieczeństwa i budżety nie są zweryfikowane. Formularze komercyjne mogą służyć wyłącznie do znalezienia właściwej osoby; nie wysłano wiadomości ani formularzy.

| Priorytet / firma | Publiczny sygnał                                                                                                                                                                                | Kogo szukać i ścieżka kontaktu                                                                                   | Co sprawdzić                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1. Autopay        | Firma opisuje rozwój Agentic Payment dla agentów AI ([źródło](https://autopay.pl/biznes)).                                                                                                      | Lider Agentic Payment, platform engineering, bezpieczeństwo; formularz na stronie biznesowej.                    | Czy potrzebują niezależnej kontroli dostępu do narzędzi, czy rozwiązują to we własnej infrastrukturze? |
| 2. Comarch        | ChatERP umożliwia odpowiedzi o danych i realizację poleceń uprawnionych użytkowników ([dokumentacja](https://pomoc.comarch.pl/chat/index.php/dokumentacja/comarch-chaterp-informacje-ogolne/)). | Lider produktu ChatERP i architekt integracji; [kontakt ERP](https://www.comarch.pl/erp/zapytaj-nas/).           | Czy wiele narzędzi i tenantów tworzy koszt obsługi polityk, czy własna platforma już go rozwiązuje?    |
| 3. XTB            | Publicznie wdrożone AI do analizy sentymentu wiadomości ([komunikat](https://www.xtb.com/pl/blog/xtb-wdraza-pierwsze-rozwiazania-ai-dla-inwestorow)).                                           | Lider AI/platformy i CISO; introdukcja do zespołu produktu przez oficjalną stronę firmy.                         | Czy poza analizą tekstu są agenci wywołujący narzędzia? Sam moduł AI tego nie dowodzi.                 |
| 4. eService       | Płatności i integracje e-commerce ([oferta](https://www.eservice.pl/)). Brak potwierdzonego sygnału agentów AI.                                                                                 | Architekt integracji, platform engineering; [kontakt](https://www.eservice.pl/kontakt), prośba o przekierowanie. | Najpierw kwalifikacja: czy agentowe workflow w ogóle istnieje? Bez tego zakończyć rozmowę.             |

W pierwszym tygodniu founder znajduje po jednej osobie technicznej i decyzyjnej w każdej firmie przez własną sieć, partnerów lub oficjalną ścieżkę kontaktu. Wielkość firmy i dopasowanie ICP potwierdza na początku rozmowy. Cel dwóch tygodni: minimum cztery niezależne firmy z udokumentowanym bólem i budżetem oraz dwie pisemne zgody na pilot. Limit kosztów: 200 USD; bez kupowania list kontaktów.

## Wiadomość inicjująca — do uzupełnienia i wysłania przez człowieka

> Dzień dobry, rozwijamy onemcp: kontrolę dostępu agentów do narzędzi, polityki kosztów i audyt wywołań. Zainteresował nas [konkretny publiczny sygnał firmy]. Chcemy zrozumieć, jak dziś zarządzacie dostępem agentów do API i systemów wewnętrznych. Czy osoba odpowiedzialna za platformę AI lub bezpieczeństwo integracji znalazłaby 25 minut na rozmowę o obecnym procesie? Nie potrzebujemy danych klientów ani sekretów. [Imię, firma, kontakt foundera].

Dla Autopay sygnałem jest Agentic Payment, dla Comarch ChatERP. W XTB nie zakładaj, że moduł sentymentu wywołuje narzędzia. Nie przedstawiaj onemcp jako produktu po pentestach ani z gotowym SSO/SCIM.

## Skrypt rozmowy, 25–30 minut

1. Kontekst (3 min): jaka jest rola rozmówcy, wielkość organizacji i zespół odpowiedzialny za agentów? Ile agentów, narzędzi/API i serwerów MCP działa dziś, a ile jest tylko planowanych? Które wywołania czytają, zapisują lub wydają pieniądze?
2. Obecny proces (6 min): kto nadaje uprawnienia, gdzie są klucze, jak zmieniacie polityki i odbieracie dostęp? Jak rozróżniacie organizacje i użytkowników? Poproś o opis ostatniej integracji, bez ujawniania sekretów.
3. Konkretne zdarzenie (6 min): kiedy ostatnio błędne wywołanie, koszt lub audyt zatrzymał pracę? Co się stało, ile osób/godzin kosztowało rozwiązanie, jaki był skutek? Jeśli nie ma zdarzenia, zapisz brak dowodu zamiast sugerować problem.
4. Alternatywy (4 min): własny proxy, Cloudflare, Kong lub istniejący IAM? Co już działa, co kosztuje utrzymanie i czym zastąpiliby onemcp? Dlaczego mieliby przenieść kontrolę z własnego systemu?
5. Zakup (5 min): kto ma budżet i zatwierdza pilota? Czy istnieje konkretna pozycja budżetowa i termin decyzji? Jakie są warunki security/legal/procurement? Zgoda rozmówcy bez uprawnień zakupowych nie potwierdza budżetu.
6. Następny krok (3 min): jeden rzeczywisty proces, właściciel techniczny, kryteria sukcesu i udział decydenta w kolejnej rozmowie. Zapytaj o pisemną zgodę na 30-dniowy pilot i warunkową cenę po nim, ustaloną z founderem.

Notuj odpowiedzi za zgodą rozmówcy. W publicznym repo przechowuj tylko zanonimizowane wyniki zaakceptowane do publikacji; personalia i poufne notatki w prywatnym CRM foundera. Cytat musi pochodzić z rozmowy i mieć zgodę na użycie.

Ból: 0 = rozmówca potwierdza brak problemu; 1 = niedogodność bez mierzalnego skutku; 2 = konkretny koszt, zdarzenie lub blokada; 3 = powtarzalny istotny koszt lub pilna blokada z właścicielem. Brak rozmowy oznaczaj „brak danych”, nie 0. Do bramki zaliczaj firmy z bólem co najmniej 2 i potwierdzonym budżetem przez osobę decyzyjną. „Pilot tak” wymaga pisemnego potwierdzenia zakresu i właściciela.

## Oferta pilota — 30 dni

**Cel:** sprawdzić kontrolowany dostęp agentów do jednego procesu firmy [nazwa] w odizolowanym środowisku. Firma wyznacza właściciela technicznego [pole] i decydenta budżetowego [pole]. Daty rozpoczęcia i zakończenia: [do ustalenia z founderem i firmą].

**Zakres:** jedna organizacja, [liczba] agentów, [liczba] narzędzi, polityki dostępu i kosztów, audyt, MFA operatorów, testy izolacji i raport z wywołań. Dane i operacje dopuszczone do próby: [uzgodnić]. Pierwszy tydzień: konfiguracja i punkt odniesienia; drugi i trzeci: uzgodnione scenariusze; czwarty: pomiar i decyzja.

**Sukces:** [liczba] scenariuszy odmowy nieuprawnionego dostępu, kompletność audytu [kryterium], limit kosztów [uzgodniony], dopuszczalna latencja [uzgodniona], czas obsługi integracji przed/po [pomiar]. Każde kryterium musi mieć metodę pomiaru i właściciela przed startem.

**Warunki:** cena pilota [pole], cena i okres licencji po pilocie [pole], limit zobowiązań [pole] — ustala founder. Koszty upstream i zakres wsparcia [pole]. SSO/SCIM, pentest, HA, SLA oraz akceptacja prawna nie są ukończone; [gotowość produkcyjna](production-readiness.md) jest podstawą rozmowy o dopuszczalnym zakresie. Pilot nie zastępuje DPA ani przeglądu bezpieczeństwa klienta.

**Decyzja po 30 dniach:** akceptacja kryteriów i płatna kontynuacja na uzgodnionych warunkach albo zakończenie z eksportem dowodów i uzgodnionym usunięciem danych.

## LOI — szkic do uzgodnienia i przeglądu prawnego

Strony: [firma klienta] oraz [podmiot foundera]. Osoby uprawnione do decyzji: [pola]. Deklarujemy zainteresowanie pilotem opisanym powyżej, od [data] do [data], z zakresem [pole] i kryteriami [pole]. Po spełnieniu kryteriów zamierzamy rozważyć zakup [zakres licencji] za [cena, waluta, okres, podatki — ustalone z founderem], pod warunkiem [security/legal/procurement]. Budżet potwierdza [rola, data, dowód]. Następne spotkanie decyzyjne: [pole].

Charakter dokumentu i skutki prawne, poufność, przetwarzanie danych oraz zasady zakończenia wymagają uzgodnienia przez strony i prawnika przed podpisem. Ten szkic nie stanowi zatwierdzonej umowy. Potwierdzenie pilota: [podpis lub pisemny dowód, data]; akceptacja foundera: [pole].

## Wyniki rozmów

| Firma    | Rola         | Ból 0–3     | Budżet tak/nie, dowód | Pilot tak/nie, dowód | Cytat za zgodą | Następny krok                 |
| -------- | ------------ | ----------- | --------------------- | -------------------- | -------------- | ----------------------------- |
| Autopay  | brak rozmowy | brak danych | brak danych           | brak danych          | —              | znaleźć właściwą osobę        |
| Comarch  | brak rozmowy | brak danych | brak danych           | brak danych          | —              | znaleźć właściwą osobę        |
| XTB      | brak rozmowy | brak danych | brak danych           | brak danych          | —              | kwalifikacja agentów/narzędzi |
| eService | brak rozmowy | brak danych | brak danych           | brak danych          | —              | kwalifikacja agentów/narzędzi |

Wniosek B0: **nie przechodzi — brak danych z rozmów**. Po każdej rozmowie aktualizuj dowody; agent może przygotować syntezę, ale nie zalicza publicznych komunikatów firm jako potwierdzonego bólu, budżetu ani zgody na pilot. Eksperyment resale z dostawcami danych pozostaje opcjonalny i niewykonany.
