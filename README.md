# SpotiRust iPhone

Version iPhone et Apple Watch de [SpotiRust](https://github.com/Codealuxz/SpotiRust), le client Spotify léger avec effets audio, paroles mot par mot et radios.

- App iPhone en Capacitor (interface web en JS natif) avec un lecteur audio natif en Swift et des effets DSP écrits en Rust.
- Lecture du son via SB'Music, bibliothèque et pilotage des appareils via l'API Spotify.
- Télécommande Spotify Connect : un titre lancé sur le PC suit sur l'écran verrouillé.
- App Apple Watch : lecture en cours, Accueil, Bibliothèque, choix de l'appareil, et lecture directe sur la montre avec des écouteurs Bluetooth.
- Reprise de la session Spotify du PC : Réglages > Comptes > « Coller une session ».

## Ce qu'il faut

- Node.js 20+ et [pnpm](https://pnpm.io)
- Une app Spotify sur le [dashboard développeur](https://developer.spotify.com/dashboard), avec l'URI de redirection `fr.codealuxz.spotirust://spotify-callback`
- Un client SB'Music (identifiant, et le secret à coller au premier lancement)
- Un compte Apple (gratuit ou payant) et un iPhone en mode développeur

Le moteur d'effets Rust est déjà compilé dans `ios/App/SpotiRustDSP.xcframework` : Rust n'est utile que pour le modifier (`native-dsp/build-ios.sh`, sur macOS).

## Préparer le projet

```bash
pnpm install
cp .env.example .env
```

Remplir dans `.env` au minimum `VITE_SPOTIFY_CLIENT_ID` et `VITE_SBM_CLIENT_ID`, puis construire l'interface et la copier dans le projet iOS :

```bash
pnpm build
pnpm exec cap sync ios
```

À refaire après chaque modification de `src/`.

## Builder avec xtool

[xtool](https://github.com/xtool-org/xtool) remplace Xcode pour builder et installer une app iOS, y compris depuis Linux ou Windows (WSL).

Ce projet est un projet Xcode : il faut **xtool 2.0** (en bêta), la seule version qui sait builder un `.xcodeproj`. La version 1.x ne builde que des paquets SwiftPM.

### 1. Installer xtool 2.0

macOS :

```bash
brew install xtool-org/tap/xtool@beta
```

Linux : prendre l'AppImage de la dernière version `2.0.0-beta` sur la [page des releases](https://github.com/xtool-org/xtool/releases), avec Swift 6 ([swift.org/install/linux](https://www.swift.org/install/linux)) et usbmuxd :

```bash
sudo apt-get install usbmuxd
chmod +x xtool-*.AppImage
sudo mv xtool-*.AppImage /usr/local/bin/xtool
```

Windows : passer par WSL avec le partage USB (usbipd), puis suivre les étapes Linux.

### 2. Configurer xtool

```bash
xtool setup
```

Choisir la connexion par mot de passe pour un compte Apple gratuit, ou par clé d'API pour un compte développeur payant. Sur Linux et WSL, xtool demande aussi le chemin d'un `Xcode.xip` (à télécharger sur [developer.apple.com](https://developer.apple.com/download/all/)) pour en extraire le SDK iOS.

### 3. Builder et installer sur l'iPhone

iPhone branché en USB, déverrouillé, mode développeur activé :

```bash
cd ios/App
xtool dev --scheme App
```

Au premier lancement, accepter « Faire confiance » sur l'iPhone, puis autoriser le développeur dans Réglages > Général > VPN et gestion de l'appareil.

### Limites de xtool à connaître

- **Pas d'Apple Watch avec xtool** : la bêta 2.0 ne builde pas encore les apps watchOS. Pour l'app montre, il faut Xcode sur un Mac (voir plus bas).
- **Sur Linux et WSL**, les catalogues d'assets ne sont pas encore compilés : l'app s'installe sans son icône.
- **Avec un compte Apple gratuit**, l'app expire au bout de 7 jours : relancer `xtool dev` pour la réinstaller. xtool préfixe aussi l'identifiant de l'app (`XTL-….fr.codealuxz.spotirust`).
- xtool 2.0 est une bêta : si une commande change, la doc à jour est sur [xtool.sh](https://xtool.sh).

## Builder avec Xcode (iPhone + Apple Watch)

Sur un Mac avec Xcode :

```bash
pnpm exec cap open ios
```

Dans Xcode, choisir son équipe dans Signing & Capabilities pour les cibles `App` et `SpotiRustWatch` (l'équipe enregistrée dans le projet est celle de l'auteur), puis lancer le schéma `App` sur l'iPhone. L'app montre s'installe avec elle.

Pour que la montre apparaisse comme destination, l'activer dans Xcode une première fois (schéma `SpotiRustWatch`, montre choisie comme destination) : c'est ce qui fait apparaître le mode développeur sur la montre.

## Organisation

| Dossier | Contenu |
|---|---|
| `src/` | Interface (JS natif) : vues, lecteur, API Spotify et SB'Music |
| `ios/App/App/` | Plugins natifs Swift : lecteur audio, écran verrouillé, barre d'onglets, relais montre |
| `ios/App/SpotiRustWatch/` | App Apple Watch (SwiftUI) |
| `native-dsp/` | Effets audio en Rust, compilés en `SpotiRustDSP.xcframework` |
