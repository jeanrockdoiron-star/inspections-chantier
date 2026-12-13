# Inspections chantier

App web hors-ligne pour relever des déficiences en protection incendie directement sur les plans.

- Importer les plans en PDF (chaque page devient une feuille) ou en image
- Toucher le plan pour placer une épingle numérotée, avec photo, catégorie, article de code, responsable et statut
- Générer un rapport PDF : plans avec épingles, puis une fiche par déficience (photo + extrait du plan)
- Exporter / importer un projet (fichier de sauvegarde)

**Aucune donnée ne quitte l'appareil.** Les plans, épingles et photos restent dans le navigateur (IndexedDB). Ce dépôt contient seulement le code de l'app.

## Installation
Ouvrir le lien de l'app une fois avec Internet, puis :
- iPhone / iPad : Safari → Partager → « Sur l'écran d'accueil »
- Android : Chrome → menu ⋮ → « Installer l'app »

Ensuite, l'app fonctionne sans réseau.

## Publication
À chaque changement sur `main`, GitHub assemble l'app (`tools/assemble.py`) avec les librairies [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0) et [jsPDF](https://github.com/parallax/jsPDF) (MIT), puis la publie sur GitHub Pages.

## Droits
© 2026. Tous droits réservés. Aucune licence n'est accordée : le code est visible, mais sa copie, sa modification ou sa redistribution ne sont pas permises sans autorisation écrite.
