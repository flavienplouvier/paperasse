# Paperasse — éditeur PDF libre

Paperasse est un éditeur PDF qui fonctionne entièrement dans le navigateur : sur
ordinateur, tablette ou téléphone Android. Les fichiers restent sur l'appareil,
rien n'est envoyé sur un serveur.

**Utiliser Paperasse en ligne : https://flavienplouvier.github.io/paperasse/**

## Fonctionnalités

**Lecture**
- Affichage fidèle de tous les PDF (moteur pdf.js) : polices intégrées, les
  14 polices standard, écritures asiatiques (CMaps), JPEG 2000, JBIG2, profils couleur.
- Zoom (boutons, Ctrl+molette, pincement à deux doigts), ajustement à la largeur.
- Miniatures, recherche plein texte insensible à la casse et aux accents.
- Sélection et copie du texte.
- PDF protégés par mot de passe (avec le mot de passe).

**Modification**
- *Modifier le texte* : touchez une ligne du PDF, elle est remplacée par un texte
  modifiable, dans la police d'origine si elle est disponible.
- Le texte sélectionné se modifie directement sur la page, dans sa police, sa
  taille et sa couleur d'origine (poignée pour le déplacer).
- Lettres absentes de la police incorporée (un PDF n'en contient que les
  caractères utilisés) : elles sont cherchées dans les autres parties de la même
  police du PDF, sinon seule la lettre manquante prend la police complète
  (installée, importée ou du catalogue libre) ; le reste du texte garde la police
  d'origine.
- Documents de l'État composés en Marianne (Cerfa…) : la police Marianne est
  chargée à la demande depuis le serveur officiel
  (`fonts.forge.apps.education.fr`) pour compléter les lettres absentes. Elle
  n'est pas incluse dans Paperasse : son usage est réservé à l'administration
  (circulaire n° 6144/SG).
- Plus généralement, la police complète d'un document est chargée à la demande,
  à la graisse exacte, quand sa licence le permet : polices de la bibliothèque
  en Light, Medium, SemiBold, ExtraBold, Black… et DejaVu (paquet officiel),
  servies par le site lui-même ; polices du catalogue Google à ces graisses
  depuis Fontsource. Les polices commerciales (Arial, Calibri, Segoe UI…)
  restent remplacées par leur équivalent le plus proche.
- Bibliothèque de 75 familles de polices libres (près de 250 styles), dont des
  équivalents aux mêmes dimensions des polices Office/Windows : Carlito
  (Calibri), Caladea (Cambria), Arimo (Arial/Helvetica), Tinos (Times New
  Roman), Cousine (Courier New), Gelasio (Georgia).
- Catalogue libre Google Fonts complet (≈ 2 000 familles, licences OFL et
  Apache) : recherche par nom, téléchargement à la demande puis disponible hors
  ligne. Index régénérable avec `npm run fonts:catalog`.
- Ajout de texte avec n'importe quelle police : bibliothèque, polices standard
  PDF, polices installées sur l'ordinateur (Chrome/Edge), fichiers TTF/OTF/TTC
  importés. Les polices sont intégrées au PDF : cyrillique, grec, arabe, chinois, japonais…
- Mise en forme : gras, italique, souligné.
- Dessin à main levée, surligneur, rectangles, ellipses, traits, flèches.
- Cache blanc : le texte qu'il recouvre est aussi retiré du fichier à
  l'enregistrement (il n'est plus copiable ni indexable). Les images et dessins
  sous le cache sont seulement recouverts.
- Tampons façon encre : modèles (Approuvé, Payé, Reçu, Confidentiel…) ou création
  libre — rectangle (cadre simple ou double), rond avec texte sur le pourtour et
  texte ou logo au centre, ovale — date du jour, couleur, police, encre plus ou
  moins usée et inclinaison ; « Mes tampons » enregistrés sur l'appareil.
- *Signer* : signatures, paraphes, mentions (« Lu et approuvé »…), identité
  (nom, « Fait à …, le … »), dessinés au doigt / au stylet, écrits
  en police manuscrite ou importés d'une photo (fond blanc retiré). Ils sont
  enregistrés sur l'appareil pour être réutilisés ; on coche ce qu'on veut
  poser et un appui sur la page les place empilés, chacun dans son cadre.
  « Parapher toutes les pages » pose la paraphe en bas à droite de chaque page.
  Sauvegarde et chargement dans un fichier pour passer d'un appareil à l'autre ;
  « Mémoriser sur cet appareil » décochable, « Tout effacer ». Il s'agit d'une
  signature manuscrite apposée, pas d'une signature électronique certifiée.
- Insertion d'images.
- Remplissage des formulaires PDF (texte, cases, listes, boutons radio).
- Création de formulaires : zones de texte (une ou plusieurs lignes), cases à
  cocher, listes déroulantes, enregistrées comme de vrais champs PDF.
- Reconnaissance de texte (OCR, Tesseract) : un PDF scanné devient cherchable,
  sélectionnable et modifiable ; le texte reconnu est ajouté de façon
  invisible sans changer l'aspect. Français, anglais, allemand, espagnol,
  italien, portugais, néerlandais et chinois, servis par le site et téléchargés
  une fois au premier usage. La reconnaissance se fait entièrement sur
  l'appareil ; les scans sont détectés à l'ouverture.
- *Détecter les modifications* (menu) : analyse d'intégrité en lecture seule,
  faite sur l'appareil. La fenêtre affiche un indice de suspicion de
  modification (heuristique, pas une preuve), et un bouton télécharge un compte
  rendu PDF détaillé. Contrôles de structure : enregistrements par ajouts
  successifs, objets remplacés, désaccord entre les dates, identifiant de
  version, historique et sessions XMP, producteur incohérent, signatures
  électroniques, marqueur d'édition d'Acrobat, JavaScript embarqué, texte ajouté
  dans une police existante. Composition des pages : texte masqué sous un
  rectangle blanc (le texte d'origine est cité), masqué puis remplacé (ancien →
  nouveau), cache blanc et texte tapé sur un scan, image incrustée, texte ajouté
  par-dessus un scan, avec la position en millimètres. Images : qualité JPEG
  estimée, qualités différentes sur une même page, niveau d'erreur de
  recompression (ELA, images JPEG seulement) et aplats parfaitement lisses sur
  un papier numérisé grainé, avec une carte de chaleur dans le compte rendu ;
  pages issues d'une capture d'écran ou d'un rendu numérique (aucun grain,
  résolution et définition d'écran, lettres lissées à franges colorées).
  Contenu (texte du PDF, ou OCR des pages scannées) : HT + TVA = TTC (les
  lignes de détail ne sont pas recalculées : colonnes trop incertaines), base × taux = TVA, taux de TVA périmés
  (19,6 % et 7 %), clés du SIRET/SIREN, de l'IBAN et du n° de TVA
  intracommunautaire, dates impossibles, montant dans une police isolée ou
  décalé sur un scan. Ces contrôles restent valables sur un scan ou une capture.
  Chaque indice est documenté avec sa valeur brute ; l'absence d'indice ne
  garantit pas l'authenticité, leur présence n'est pas une preuve de fraude.
- Interface en 8 langues : français, anglais, allemand, espagnol, italien,
  portugais, néerlandais, chinois. La langue du navigateur est détectée au
  démarrage (anglais si elle n'est pas prise en charge) et se change par le
  drapeau (accueil, à droite du nom du document, bas du menu sur téléphone) ;
  elle règle aussi la langue de reconnaissance de texte. Seul le français est
  intégré : une autre langue (≈ 10 ko) est téléchargée au premier choix puis
  gardée hors ligne.
- Déplacement, redimensionnement, duplication, annulation/rétablissement.

**Pages**
- Rotation, suppression, duplication, réorganisation, page blanche.
- Fusion de plusieurs PDF, extraction de pages, conversion d'images en PDF.
- Compression (menu ⋮ → Compresser le PDF) : sans perte, recommandée (images à
  150 ppp) ou forte (96 ppp). Les images sont réduites d'après leur taille
  d'affichage réelle et réencodées en JPEG sur l'appareil ; une image n'est
  remplacée que si le résultat est nettement plus léger.
- Numérotation des pages, en-tête et pied de page (page, total, date, titre),
  filigrane, propriétés du document (titre, auteur, sujet, mots-clés).
- Enregistrement au choix en PDF, PNG, JPG, WebP, AVIF ou HEIC, pour tout
  document (pas seulement les scans) : toutes les pages, une saisie comme à
  l'impression (« 1-3, 5 »), ou la sélection des miniatures (bouton
  « Enregistrer la sélection », menu ⋮ → Enregistrer en image). En image,
  chaque page devient un fichier, rendu sans perte de détail : résolution
  d'origine des photos et scans, 3000 px pour le texte, au plus 300 ppp.

**Numérisation (appareil photo)**
- *Scanner un document* : la feuille est détectée en direct dans l'image de la
  caméra, ses bords sont proposés et s'ajustent au doigt (loupe pendant le
  glissement), puis la page est redressée.
- Ombres et dominante de couleur retirées, fond blanchi ; rendus « Éclairci »,
  « Gris », « Noir et blanc » ou « Original ».
- Plusieurs pages, rotation, recadrage après coup ; flash (lampe) sur les
  téléphones qui le permettent, sinon appareil photo du téléphone ou import de photos.
- Le PDF (pages au format A4) s'ouvre dans l'éditeur, la date du jour déjà
  proposée dans son nom.
- Tout le traitement se fait sur l'appareil.

**Partout**
- Interface adaptée au téléphone (barre d'outils en bas, panneaux en tiroir).
- Application installable (PWA) et utilisable hors ligne.
- Sauvegarde automatique du travail en cours dans le navigateur, proposé à la
  reprise sur l'écran d'accueil (sauf PDF protégés par mot de passe).
- Enregistrement, partage (Android) et impression.
- Nom du fichier choisi à chaque enregistrement ou partage, avec une date
  facultative : format `2026-11-05` ou `05-11-2026`, au début ou à la fin du nom,
  espaces remplacés ou non par des « _ » (`Facture_EDF_2026-11-05.pdf`). Les
  réglages sont retenus d'une fois sur l'autre. Si le nom contient déjà une date
  (au début ou à la fin), elle peut être remplacée : la nouvelle reprend son
  format, sa place et son séparateur.

## Démarrer

Prérequis : Node.js 22.19+ ou 24.11+.

```bash
npm install
npm run dev
```

Puis ouvrez http://localhost:5173.

| Commande            | Rôle                                      |
| ------------------- | ----------------------------------------- |
| `npm run dev`       | serveur de développement                  |
| `npm test`          | tests unitaires (Vitest)                  |
| `npm run typecheck` | vérification TypeScript                   |
| `npm run build`     | build de production dans `dist/`          |
| `npm run preview`   | prévisualise le build                     |

Pour éprouver le moteur sur vos propres PDF (modifier du texte, compression,
ajout de pages, puis relecture du fichier produit pour détecter un texte, un
champ ou une page perdus), sans que les fichiers quittent le dossier :
`CORPUS=~/mes-pdf npx vitest run src/corpus.test.ts`. Le rapport est écrit dans
`corpus-report.md` (à ne pas versionner : il cite les noms de vos fichiers).

`npm run dev` et `npm run build` copient d'abord dans `public/pdfjs/` les
ressources de pdf.js nécessaires au rendu des polices, et dans `public/fonts/`
la bibliothèque de polices (paquets `@expo-google-fonts/*`, toutes les graisses
de chaque famille, et DejaVu : environ 165 Mo chargés uniquement à l'usage),
et dans `public/ocr/` le moteur de reconnaissance de texte avec ses 8 langues
(environ 26 Mo). Pour ajouter une famille :
`npm install -D @expo-google-fonts/<famille>` puis `npm run assets`.

## Polices non libres (Calibri, Arial, Helvetica Neue…)

Les polices commerciales ne peuvent pas être redistribuées avec l'application.
Pour les utiliser quand même :

1. **Polices de l'ordinateur** (Chrome ou Edge sur ordinateur) : dans le
   sélecteur de police, « Utiliser mes polices installées ». Toutes les polices
   de Windows, d'Office ou d'Adobe Fonts présentes sur le poste deviennent
   disponibles, et « Modifier le texte » les retrouve automatiquement.
2. **Fichier de police** (tous appareils, Android compris) : « Importer
   TTF/OTF… » avec un fichier dont vous détenez la licence.
3. **À défaut**, Paperasse choisit l'équivalent libre le plus proche, aux mêmes
   dimensions pour les polices Office courantes.

L'intégration d'une police dans un PDF dépend de sa licence ; la plupart des
polices Windows et Office l'autorisent pour l'impression et l'affichage.

## Publier sur GitHub Pages

1. Créez un dépôt sur GitHub et poussez ce projet sur la branche `main`.
2. Dans **Settings → Pages → Build and deployment**, choisissez **GitHub Actions**.
3. Le workflow `.github/workflows/deploy.yml` publie l'application à chaque
   push sur `main`, à l'adresse `https://<utilisateur>.github.io/<dépôt>/`.

La version officielle est publiée sur https://flavienplouvier.github.io/paperasse/.

Le build utilise des chemins relatifs : il fonctionne aussi sur tout hébergement
statique (Netlify, Cloudflare Pages, serveur web…).

## Installer sur Android

Ouvrez https://flavienplouvier.github.io/paperasse/ dans Chrome, puis menu ⋮ → **Installer l'application**
(ou **Ajouter à l'écran d'accueil**). Paperasse s'ouvre alors en plein écran et
fonctionne sans connexion.

## Limites actuelles

- *Modifier le texte* retire réellement l'ancien texte du fichier à l'enregistrement
  (il n'est plus copiable ni indexable). Exceptions, où l'ancien texte est seulement
  recouvert d'un cache : PDF scanné (le texte fait partie de l'image), texte placé
  dans un sous-dessin (XObject) et polices à encodage CMap non standard.
  Ces mêmes exceptions valent pour le cache blanc : sur un scan, ne comptez pas
  sur lui pour supprimer une information de l'image.
- Sur Android, les polices de l'appareil ne sont pas accessibles aux sites web :
  importez un fichier TTF/OTF pour écrire dans une autre police que les polices standard.
- Les PDF chiffrés sont réenregistrés page par page en image (texte non
  sélectionnable), et uniquement si leurs permissions autorisent la modification.
- Les formulaires XFA (anciens formulaires dynamiques Adobe) ne sont pas remplissables.
- Numérisation : la détection automatique a besoin d'un fond qui contraste avec
  la feuille (feuille blanche sur table blanche : ajustez les coins à la main).
  Le flash n'est pilotable que là où le navigateur l'autorise (Chrome sur Android) ;
  sur iPhone, le bouton « appareil photo du téléphone » ouvre la caméra native et son flash.

## Traduire l'interface

Les phrases sont écrites en français dans le code avec `t("…")` (variables
`{nom}`, pluriels `tn("{n} page", "{n} pages", n)`, libellés de constantes
`msg("…")`). `npm run i18n` met à jour la liste de référence
`src/locales/fr.json` et indique les phrases manquantes de chaque langue ;
chaque langue est un fichier `src/locales/<code>.json` (phrase française →
traduction). Les tests échouent si une phrase n'est pas traduite ou si une
variable a été perdue.

## Architecture

```
src/
  App.tsx                 état du document, historique, mise en page
  components/
    PageView.tsx          rendu d'une page (canvas + texte + annotations SVG)
    Thumbnails.tsx        miniatures et opérations sur les pages
    PropertiesPanel.tsx   réglages de l'outil / de l'élément sélectionné
    FontPicker.tsx        choix de police (standard, installées, importées)
    SearchPanel.tsx, FormsPanel.tsx
    SignDialog.tsx        signatures, paraphes, mentions, identité, tampons enregistrés
    Scanner.tsx           numérisation (caméra, recadrage, filtres), chargé à la demande
  lib/
    pdfjs.ts              ouverture et rendu (pdf.js)
    exportPdf.ts          écriture des annotations dans le PDF (pdf-lib)
    pageOps.ts            rotation, suppression, fusion, extraction…
    forms.ts              lecture et remplissage des formulaires
    fonts.ts              registre et correspondance des polices
    fontkitCompat.ts      prise en charge des collections de polices (.ttc)
    rasterExport.ts       export des PDF chiffrés
    scan.ts               détection de la feuille, redressement, nettoyage des ombres
    signatures.ts         éléments de signature enregistrés (IndexedDB), sauvegarde, empilement
```

Les annotations sont gardées dans l'espace de coordonnées PDF et rattachées à
un identifiant de page stable : elles suivent les rotations et réorganisations.
Elles sont dessinées dans le contenu des pages à l'enregistrement, donc visibles
dans tous les lecteurs PDF.

## Licence

Code de Paperasse : [MIT](LICENSE).

Bibliothèques principales : [pdf.js](https://github.com/mozilla/pdf.js)
(Apache-2.0), [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT),
[@pdf-lib/fontkit](https://github.com/Hopding/fontkit) (MIT),
[React](https://react.dev) (MIT), [tesseract.js](https://github.com/naptha/tesseract.js)
(Apache-2.0) et ses données de langues (`@tesseract.js-data`, MIT / Apache-2.0).
Les polices de la bibliothèque sont sous
licence SIL Open Font License ou Apache 2.0 ; chaque dossier de
`public/fonts/` contient sa licence. Les polices que vous importez restent
soumises à leur propre licence, notamment pour leur intégration dans des PDF.
