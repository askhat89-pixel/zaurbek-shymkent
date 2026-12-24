# «Заурбек» — Capacitor мобильді қосымшалары (Android & iOS)

Екі бөлек нативті қосымша жобасы:
- **`mobile/buyer`** — **Заурбек** (`kz.zaurbek.shop`) — сатып алушы қосымшасы
- **`mobile/seller`** — **Заурбек Бизнес** (`kz.zaurbek.seller`) — сатушы қосымшасы (ИП/ТОО, ҚҚС 16%, 1С XML & OData, сурет қосу)

## 1. Android APK жинау (тестке)
GitHub репозиторийінде **Actions → Build Android APKs** бөлімінен дайын `zaurbek-buyer-apk` және `zaurbek-seller-apk` файлдарын жүктеп алып, Android телефонға тікелей орната аласыз.

Локалды жинау:
```bash
cd mobile/buyer
npm install && npx cap sync android
cd android && ./gradlew assembleDebug
```

## 2. Google Play Market (.aab)
1. Google Play Console аккаунтын ашыңыз (**\$25**, бір рет).
2. `android/app` ішінде release keystore жасаңыз (`keytool -genkey ...`).
3. `./gradlew bundleRelease` → `app-release.aab` файлын Play Console-ға жүктеңіз.

## 3. Apple App Store (.ipa)
1. Apple Developer Program (**\$99 / жыл**).
2. Mac компьютерінде Xcode арқылы ашыңыз:
   ```bash
   cd mobile/buyer
   npm install && npx cap sync ios
   npx cap open ios
   ```
3. Signing & Capabilities бөлімінде өзіңіздің Team таңдап → **Product → Archive → Distribute App**.

> **Ескерту:** App Store / Play Market модерациясынан өту үшін демо-төлемнің орнына нақты төлем шлюзі (Kaspi Pay / Freedom Pay / Epay Halyk), ОФД (Webkassa/ReKassa), backend API және Privacy Policy бетін қосу қажет.
