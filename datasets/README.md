# Datasets

Data used to build, test and demonstrate Cropify. Each folder lists its source and licence.

| Folder                 | What it is                                                         | Used for in Cropify                                           |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| `crop_recommendation/` | 2,200 soil and climate records labelled with a suitable crop       | Typical N, P, K, pH and climate ranges for the twin           |
| `leaf_images/`         | 60 tomato leaf photos from PlantVillage, 15 per class              | Disease Doctor demonstrations and classifier testing          |
| `weather/`             | Hourly and daily weather at Selu, near Nagpur, 6 Jul to 2 Nov 2026 | Weather inputs for the reasoning rules                        |
| `soil/`                | Soil profile at Selu from SoilGrids, four depths                   | Baseline soil properties for the farm twin                    |
| `reasoning_engine/`    | Rule base, scenario results and the 10,000-state evaluation        | Reproducing the results reported in the thesis                |
| `demo_farm/`           | The demonstration farm shown in the Cropify website                | Farm profile, zones, timeline and advice behind the app pages |

## crop_recommendation/

`Crop_recommendation.csv`: 2,200 rows, 22 crops with 100 rows each.

| Column        | Meaning                                             |
| ------------- | --------------------------------------------------- |
| `N`, `P`, `K` | Soil nitrogen, phosphorus, potassium (ratio values) |
| `temperature` | Air temperature (°C)                                |
| `humidity`    | Relative humidity (%)                               |
| `ph`          | Soil pH                                             |
| `rainfall`    | Rainfall (mm)                                       |
| `label`       | Crop suited to these conditions                     |

The columns match what the 7-in-1 soil probe and the DHT22 sensor measure, so the data shows typical ranges for each crop.

Source: Crop Recommendation Dataset (Atharva Ingle, Kaggle), via the copy in [gabbygab1233/Crop-Recommender](https://github.com/gabbygab1233/Crop-Recommender).

## leaf_images/

Four folders with 15 colour photos each (256 × 256 JPEG): `early_blight`, `late_blight`, `septoria_leaf_spot` and `healthy`. These are the four classes the reasoning engine works with.

Source: PlantVillage Dataset, [spMohanty/PlantVillage-Dataset](https://github.com/spMohanty/PlantVillage-Dataset), `raw/color/Tomato___*`. Licence: CC BY-SA 3.0. Cite as: S. P. Mohanty, D. P. Hughes and M. Salathé, "Using deep learning for image-based plant disease detection," _Front. Plant Sci._, vol. 7, 2016.

## weather/

Recorded weather for the farm area at Selu (20.85° N, 78.72° E) over the project period.

- `selu_hourly_2026-07-06_to_2026-11-02.csv`: air temperature (°C), relative humidity (%), precipitation (mm), soil temperature at 0 to 7 cm (°C) and soil moisture at 0 to 7 cm (m³/m³), every hour.
- `selu_daily_2026-07-06_to_2026-11-02.csv`: daily maximum and minimum temperature, total precipitation and mean relative humidity.

The first two lines of each file give the grid point, elevation and time zone; the column header starts on line 4.

Source: [Open-Meteo Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api) (ERA5 and ERA5-Land reanalysis). Licence: CC BY 4.0.

## soil/

- `selu_soilgrids_profile.csv`: mean values at 0 to 5, 5 to 15, 15 to 30 and 30 to 60 cm for pH (water), total nitrogen, soil organic carbon, clay, sand, silt, cation exchange capacity and bulk density, already converted to the units shown.
- `selu_soilgrids_raw.json`: the full response from the SoilGrids API.

Source: [ISRIC SoilGrids 2.0](https://soilgrids.org), queried at 20.85° N, 78.72° E. Licence: CC BY 4.0.

## reasoning_engine/

Produced by running Cropify's reasoning engine (`src/lib/reasoning-engine.ts`).

- `rule_base.csv`: the seven rules, their conditions and their effect.
- `scenario_results.csv`: the three scenarios (humid monsoon week, cold and wet nights, dry healthy canopy), with the classifier output, the result after the rules, the rules that fired and the actions blocked.
- `evaluation_states.csv`: the 10,000 field states from the randomised evaluation (fixed seed 42), with each state's inputs, the classifier probabilities, the result after the rules, the diagnosis, the rules that fired, any blocked actions and whether a spray was recommended.

These reproduce the reported results: the diagnosis changed in 871 states (8.7%), a spray veto applied in 3,637 states, and no spray was recommended in any of them.

## demo_farm/

The sample data behind the demonstration farm shown on the Cropify website (Farm Twin, Crop Intelligence, Weather, History and Reports pages). It is exported from `src/lib/agri-data.ts`, so the files and the website always match.

| File                                                     | Contents                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `farm_profile.csv`                                       | Farm details: location, size, crop, variety, sowing date, soil, irrigation, fertiliser and current scores |
| `zones.csv`                                              | The six management zones with health score, soil moisture, disease probability, condition and advice      |
| `health_breakdown.csv`                                   | The farm health indicators (disease, water, nutrient, weather and pest risk, growth)                      |
| `weekly_weather.csv`                                     | The seven-day weather shown on the dashboard                                                              |
| `yield_history.csv`                                      | Actual and predicted yield for past Kharif and Rabi seasons                                               |
| `field_timeline.csv`                                     | Dated events from planting to the disease episode and its outcome                                         |
| `recommendations.csv`                                    | Current recommendations with priority, reason and source                                                  |
| `knowledge_graph_nodes.csv`, `knowledge_graph_edges.csv` | The knowledge graph: entities and their relations, with farmer-reported links marked                      |
| `interview_questionnaire.csv`                            | The 25 farmer interview questions in Hinglish, in two sections                                            |

To change the demonstration farm, edit `src/lib/agri-data.ts` and export the files again.
