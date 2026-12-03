-- Cropify: queries to run live in the Supabase SQL editor during the demonstration.

-- 1. The headline result, computed straight from the 10,000 evaluation states:
--    8.7% of diagnoses changed by the rules, 3,637 states with a spray veto, 0 sprays recommended.
select * from veto_safety_check;

-- 2. Zones that need attention right now (what the Farm Twin highlights).
select * from zone_alerts;

-- 3. The rule base: evidence rules re-weight the model, veto rules block unsafe actions.
select rule_id, kind, conditions, consequence from rules order by rule_id;

-- 4. How often each rule fired across the evaluation.
select r.rule_id, r.kind, count(e.id) as times_fired
from rules r
left join evaluation_states e on e.rules_fired like '%' || r.rule_id || '%'
group by r.rule_id, r.kind
order by times_fired desc;

-- 5. Example: the AI said one disease, the rules corrected it using field context.
select state_id, classifier_top as ai_said, diagnosis as after_rules, humidity_pct, temperature_c,
       leaf_wetness_h, rules_fired
from evaluation_states
where diagnosis_changed
limit 10;

-- 6. Monsoon conditions at Selu: wettest days of the season.
select recorded_at as day, precipitation_sum_mm, relative_humidity_2m_mean_pct
from weather_daily
order by precipitation_sum_mm desc
limit 7;

-- 7. Typical soil needs per crop (Kaggle crop recommendation data).
select label as crop, round(avg(n)) as n, round(avg(p)) as p, round(avg(k)) as k, round(avg(ph), 1) as ph
from crop_recommendation
group by label
order by label;
