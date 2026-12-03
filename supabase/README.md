# Cropify database (Supabase)

The same data that powers the Cropify website, as a PostgreSQL database on Supabase: 17 tables and about 15,400 rows, built from the files in `datasets/`.

| Table                                            | Rows       | What it holds                                                   |
| ------------------------------------------------ | ---------- | --------------------------------------------------------------- |
| `farm_profile`                                   | 23         | The demonstration farm: location, crop, soil, irrigation        |
| `zones`                                          | 6          | Management zones with health, moisture, disease risk and advice |
| `health_indicators`                              | 6          | Farm health scores shown on the dashboard                       |
| `weekly_weather`                                 | 7          | Seven-day weather on the dashboard                              |
| `yield_history`                                  | 6          | Actual and predicted yield per season                           |
| `field_timeline`                                 | 8          | Dated events from planting to outcome                           |
| `recommendations`                                | 5          | Current recommendations with priority and reason                |
| `knowledge_graph_nodes`, `knowledge_graph_edges` | 11, 12     | The agronomy knowledge graph                                    |
| `interview_questions`                            | 25         | Farmer interview questionnaire                                  |
| `rules`                                          | 7          | The neuro-symbolic rule base (evidence and veto rules)          |
| `scenario_results`                               | 3          | Reasoning engine output for the three scenarios                 |
| `evaluation_states`                              | 10,000     | The randomised evaluation of the rules                          |
| `weather_hourly`, `weather_daily`                | 2,880, 120 | Open-Meteo weather and soil moisture at Selu                    |
| `soil_profile`                                   | 32         | SoilGrids soil profile at Selu                                  |
| `crop_recommendation`                            | 2,200      | Soil and climate ranges per crop (Kaggle)                       |

Two views are included: `zone_alerts` (zones that need attention) and `veto_safety_check` (the headline result, computed live from the evaluation table). Every table has row level security on, with a read-only public policy.

## Set it up (about 5 minutes)

1. Go to [supabase.com](https://supabase.com), sign in and click **New project** (the free plan is enough). Name it `cropify`, pick the Mumbai region, and wait for it to start.
2. Open **SQL Editor → New query**. Paste and run each file in this order:
   1. `schema.sql` (creates the tables and views)
   2. `seed.sql` (farm, weather, soil, rules and crop data)
   3. `seed_evaluation_1.sql` to `seed_evaluation_4.sql` (the 10,000 evaluation states, in four parts)
3. Open **Table Editor** to browse the tables, or run the queries in `demo_queries.sql`.

Run `schema.sql` only once. To start again, delete the project or drop the tables first.

## What to show

- **Table Editor:** `zones`, `rules` and `evaluation_states`.
- **SQL Editor:** `select * from veto_safety_check;` returns 10,000 states, 871 diagnoses changed (8.7%), 3,637 states with a spray veto and 0 sprays recommended despite a veto. These are the results reported in the thesis, computed directly from the stored data.
- **Database → Schema Visualizer:** the table layout.

## Regenerating

The SQL files are generated from `datasets/`. After changing the data, run:

```bash
python3 supabase/build.py
```
