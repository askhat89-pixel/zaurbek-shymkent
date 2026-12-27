# Google Play & Apple App Store — Жариялау пакеті (Заурбек v1.2.0)

> **Маңызды:** `zaurbek-upload.jks` кілтін (`/home/antigravity/.zaurbek-signing/`) **міндетті түрде өзіңізде қауіпсіз сақтап қойыңыз**. Google Play-ге бірінші `.aab` жүктегеннен кейін кілт жоғалса, болашақта жаңарту жіберу қиындайды.

---

## 1. Google Play Console — Дайын жинақтар (Signed AAB)
- **Сатып алушы қосымшасы:** `download/zaurbek-buyer-release.aab` (`kz.zaurbek.shop`, `versionCode: 4`, `versionName: 1.2.0`)
- **Сатушы PRO қосымшасы:** `download/zaurbek-seller-release.aab` (`kz.zaurbek.seller`, `versionCode: 5`, `versionName: 1.2.0`)
- **Қолтаңба сертификаты SHA-256:** `0d25ad988a6c2576b3b11071655b3e6d8bf4692efd05bfd9266234cd80b6be50`

### Міндетті URL сілтемелері
| Өріс | URL |
|---|---|
| **Privacy Policy** | `https://zaurbek.kz/privacy.html` |
| **Delete Account / Data Deletion URL** | `https://zaurbek.kz/delete-account.html` |
| **Terms / Public Offer** | `https://zaurbek.kz/offer.html` |
| **Website** | `https://zaurbek.kz` |
| **Support Phone / WhatsApp** | `+7 (702) 210-05-32` |

### Дүкен сипаттамасы (Buyer — `kz.zaurbek.shop`)
- **App name (≤30):** `Заурбек — Электр & Құрылыс`
- **Short description KK (≤80):** `Шымкент: электротовар, құрылыс материалдары, 2% кэшбек, Excel смета/КП.`
- **Short description RU (≤80):** `Шымкент: электрика и стройматериалы, кэшбек 2%, Excel смета и КП.`
- **Full description KK:**
  > «Заурбек» — Шымкент қаласындағы электротовар мен құрылыс материалдары дүкені (Арғынбеков көш., 5/7).
  > • Жеке тұлғаларға: ИП БАТЫРХАН (ҚҚС-сыз), 2% кэшбек сатылған тауар сомасына.
  > • Бизнеске (ИП / ТОО): ИП БАТЫРХАН немесе ТОО «Electicity SHYM» (ҚҚС 16%, ЭСФ, Счет на оплату).
  > • Жеткізу: жеңіл тауар — 2 000 ₸, ауыр жүк (цемент, гипсокартон) — салмақ пен көлеммен, өзі алып кету — 0 ₸.
  > • Электриктер мен прорабтарға: Excel / CSV материалдар тізімінен автоматты смета және A4 коммерциялық ұсыныс (КП).
  > • Қауіпсіздік: PIN-код, саусақ ізі / Face ID, 30 минуттық авто-бұғат, аккаунтты қосымша ішінен өшіру.
- **Full description RU:**
  > «Заурбек» — магазин электротоваров и стройматериалов в Шымкенте (ул. Аргынбекова, 5/7).
  > • Физлицам: ИП БАТЫРХАН (без НДС), единый кэшбек 2% на сумму товаров.
  > • Бизнесу (ИП / ТОО): выбор ИП БАТЫРХАН или ТОО «Electicity SHYM» (НДС 16%, ЭСФ, счёт на оплату).
  > • Доставка: лёгкие товары — 2 000 ₸, тяжёлые грузы — по весу и объёму, самовывоз — 0 ₸.
  > • Автоматическая смета и коммерческое предложение (КП) из Excel / CSV для электриков и прорабов.
  > • Защита: PIN-код, биометрия / Face ID, автоблокировка через 30 минут, удаление аккаунта внутри приложения.
- **Category:** Shopping (Сауда)
- **Content rating:** Everyone (3+)

### Дүкен сипаттамасы (Seller PRO — `kz.zaurbek.seller`)
- **App name (≤30):** `Заурбек Бизнес PRO`
- **Short description KK (≤80):** `Заурбек қызметкерлеріне: тапсырыс, қойма, 1С, пайда және аудит панелі.`
- **Short description RU (≤80):** `Для сотрудников Заурбек: заказы, склад, 1С, прибыль и аудит.`
- **Category:** Business (Бизнес)

### Google Play Data Safety (Нақты жауаптар)
- **Data collected?** YES (TLS арқылы шифрланған).
  - **Personal info:** Name, Phone number, Email address, Physical address (delivery) — *App functionality, Account management*.
  - **Financial info:** Purchase history & invoice requisites (BIN/IBAN for B2B) — *App functionality*. **Банк картасының нөмірі мен CVV САҚТАЛМАЙДЫ.**
  - **Photos / Videos (`kz.zaurbek.seller` ғана):** тек сатушы тауар суретін түсіргенде/таңдағанда.
- **Data shared with third parties for ads?** **NO**.
- **Account deletion available in-app & web?** **YES** (`Профиль → Аккаунтты өшіру` және `https://zaurbek.kz/delete-account.html`).
- **Biometrics:** тек құрылғыдағы Android `BiometricPrompt` арқылы өңделеді, серверге жіберілмейді.

### Reviewer Notes (Google Play & Apple — құпиясөздерді чатқа/git-ке жазбай, тек консольдің App Access бөліміне енгізіңіз!)
- **Buyer (`kz.zaurbek.shop`):** тіркелмей-ақ каталогты, себетті және Excel смета/КП бөлімін толық қарауға болады. Кіру үшін модераторға жеке тест email/код немесе демо-телефон нөмірін Play Console `App access` өрісіне жазыңыз.
- **Seller PRO (`kz.zaurbek.seller`):** тек рұқсаты бар қызметкерлерге арналған (B2B app). Модераторға уақытша `manager` рөлімен бөлек тест телефон/PIN жасап, тек **App Access / Review Notes** өрісіне енгізіңіз (тексеру аяқталған соң өшіресіз).

---

## 2. Apple App Store Connect — Чеклист
- **Apple Developer Program:** `\$99 / жыл`, **`ИП БАТЫРХАН`** немесе **`ТОО «Electicity SHYM»`** (D-U-N-S нөмірі қажет).
- **Bundle IDs:** `kz.zaurbek.shop`, `kz.zaurbek.seller`.
- **`.ipa` жинағы:** Linux VM-де Xcode болмағандықтан, **Mac + Xcode** немесе **Codemagic CI** арқылы `mobile/buyer/ios` және `mobile/seller/ios` жобаларын қол қойып App Store Connect-ке жүктеу керек.
- **Guideline 4.2 (Minimum Functionality) ескертпесі:** жарияламас бұрын:
  1. Басты тауарларға **нақты фотолар** жүктеңіз (тек SVG емес).
  2. Нақты **`ИП БАТЫРХАН`** эквайрингін (**Freedom Pay / Kaspi Pay / Halyk**) + **`re:Kassa`** чегін қосыңыз.
  3. **Delete Account** батырмасы қазірдің өзінде дайын ✓ (`v1.2.0`).

---

## 3. Google Play-ге жариялау қадамдары (қысқа)
1. [play.google.com/console](https://play.google.com/console) → `Create account` (**Organization** ретінде ашсаңыз — 14 күндік тестер талабы жоқ).
2. `Create app` → `Заурбек — Электр & Құрылыс` (`kz.zaurbek.shop`).
3. `Privacy Policy`, `Delete Account URL`, `Data Safety`, `App Access`, скриншоттар (телефон 1080×1920), 512×512 иконка (`icons/buyer-512.png`).
4. `Production` (немесе `Internal testing`) → **`zaurbek-buyer-release.aab`** жүктеу → `Roll out`.
5. Екінші қолданба ретінде **`kz.zaurbek.seller`** → **`zaurbek-seller-release.aab`** жүктеу.
