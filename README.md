# Fractale sphérique

L’ensemble de Mandelbrot dans le navigateur, calculé sur le GPU (WebGL2). C’est le portage web de
[c-_fractal_display](https://github.com/R-luiz/c-_fractal_display) (C++/SDL2), avec les mêmes fonctions
mathématiques (`pixelToComplex`, `zoom`, `pan`, `calculateFractalColor`) et les mêmes niveaux de gris.

L’image 2D est plaquée sur la face intérieure d’une sphère : l’œil est au centre, on regarde autour et on se
déplace à l’intérieur. Le mode plat affiche l’image 2D comme le programme d’origine. Le panneau en haut à droite
règle tous les paramètres (itérations, bornes et grille du plan, caméra, résolution).

## Lancer

```sh
npm install
npm run dev     # serveur de développement
npm run build   # vérification des types puis build statique dans dist/
npm run deploy  # build puis publication sur https://fractal.robinluiz.fr (Cloudflare Workers, wrangler.toml)
```

## Commandes

| Commande | Mode sphère | Mode plat |
| --- | --- | --- |
| Glisser (souris ou doigt) | regarder autour | déplacer le plan |
| Molette | champ de vision | zoom du plan sous le curseur |
| Maj + molette, Ctrl + molette | zoom du plan sous le curseur | zoom du plan sous le curseur |
| Pincer (deux doigts) | champ de vision | zoom du plan entre les doigts |
| Z Q S D (AZERTY) / W A S D (QWERTY) | avancer, gauche, reculer, droite | — |
| Espace / Maj gauche | monter / descendre | — |
| Flèches | déplacer le plan | déplacer le plan |
| `+` / `-` (pavé numérique compris) | itérations ± 100 | itérations ± 100 |
| R | réinitialiser | réinitialiser |
| M | passer en mode plat | passer en mode sphère |

Comme la fonction `zoom` d’origine, le zoom du plan recentre l’image sur le point visé. Les raccourcis clavier
sont ignorés tant qu’un champ de saisie du panneau a le focus.
