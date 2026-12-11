# Human preference dataset

The judge returns five normalized feature values for every reference/drawing pair.
To train a ranking head, collect human pairwise preferences for drawings made
against the SAME reference image.

## drawings.csv

reference_id,drawing_id,semantic,edge,shape,composition,color

- One row per submitted drawing.
- Feature values come from the scorer /score response and must be between 0 and 1.
- Keep reference IDs stable and drawing IDs unique within each reference.

## preferences.csv

reference_id,winner_id,loser_id

- One row per human comparison.
- The winner must be the drawing judged more accurate.
- Compare only drawings for the same reference.
- Collect independent judgments where possible; do not let one person's repeated votes dominate.

## Training

    python scorer/train_ranker.py --drawings data/drawings.csv --preferences data/preferences.csv

The script keeps entire reference images out of the holdout fold, reports holdout
pairwise accuracy, then trains the final pairwise logistic ranking head on all
available comparisons. It requires at least 25 distinct reference groups, 160 training
comparisons and 40 holdout comparisons. These are minimum gates, not a promise
that the learned ranking is accurate; review holdout accuracy before deployment. The script refuses to publish a ranker below 0.65 holdout pairwise accuracy.
This is a minimum release gate, not proof of fairness; review errors and label
quality before deployment.
