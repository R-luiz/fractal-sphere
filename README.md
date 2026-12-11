# Fractale sphérique

**En ligne : https://fractal.robinluiz.fr**

L’ensemble de Mandelbrot dans le navigateur, calculé sur le GPU (WebGL2). C’est le portage web de
[c-_fractal_display](https://github.com/R-luiz/c-_fractal_display) (C++/SDL2), avec les mêmes fonctions
mathématiques (`pixelToComplex`, `zoom`, `pan`, `calculateFractalColor`) et, avec la palette « Gris (original) »,
les mêmes niveaux de gris.

L’image 2D est plaquée sur la face intérieure d’une sphère : l’œil est au centre, on regarde autour et on se
déplace à l’intérieur. Le mode plat affiche l’image 2D comme le programme d’origine. On se déplace dans la fractale
en zoomant. Le panneau en haut à droite règle tous les paramètres (itérations, centre, zoom et grille du plan,
couleurs, caméra, résolution).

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
| Molette | zoom sous le curseur | zoom sous le curseur |
| Ctrl + molette, Maj + molette | champ de vision | zoom sous le curseur |
| Glisser (souris ou doigt) | regarder autour | déplacer le plan |
| Pincer (deux doigts) | zoom entre les doigts | zoom entre les doigts |
| Double-clic, double appui | zoom × 2 sur le point visé | zoom × 2 sur le point visé |
| Z / S maintenues (W / S en QWERTY) | zoom avant / arrière au centre de l’écran, 4 fois plus vite avec Maj | idem |
| Q / D (A / D en QWERTY), flèches | déplacer le plan | déplacer le plan |
| `+` / `-` (pavé numérique compris) | itérations ± 100 | itérations ± 100 |
| R | réinitialiser | réinitialiser |
| M | passer en mode plat | passer en mode sphère |

Le zoom garde le point visé sous le curseur (le `zoom` d’origine, suivi du `pan` qui ramène le point). Vers
l’avant il n’a pas de limite ; vers l’arrière il s’arrête à la vue de départ. `+` / `-` et toute modification du
nombre d’itérations dans le panneau désactivent les itérations automatiques, qui suivent sinon la profondeur du
zoom. La position de l’œil se règle dans le panneau. Les raccourcis clavier sont ignorés tant qu’un champ de
saisie du panneau a le focus.

## Zoom illimité

Tant que les flottants 32 bits du GPU distinguent les pixels, le shader est le portage littéral du calcul
d’origine. Au-delà, une orbite de référence est calculée en haute précision sur le processeur et le GPU n’itère
que l’écart de chaque pixel à cette orbite (l’en-tête du panneau affiche alors « précision étendue », et
« calcul… » pendant le calcul de l’orbite). Il n’y a plus de mur de précision : la seule limite est le temps de
calcul, qui augmente avec la profondeur et le nombre d’itérations.

## Couleurs

« Gris (original) » reproduit exactement le programme d’origine : gris = itérations / maximum, noir dans
l’ensemble. Les autres palettes (Feu, Océan, Arc-en-ciel, Crépuscule) laissent l’ensemble en noir et répètent
leurs couleurs toutes les « cycle » itérations, décalées par « décalage ». Le lissage remplace le nombre entier
d’itérations par un compte fractionnaire, avec un rayon d’échappement plus grand : il efface les bandes de
couleur mais s’écarte du calcul d’origine.
