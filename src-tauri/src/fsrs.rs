//! Planificateur de répétition espacée **FSRS-4.5** (Free Spaced Repetition Scheduler),
//! l'algorithme utilisé par Anki depuis la version 23.10. Implémentation autonome (std uniquement).
//!
//! Modèle : chaque carte a une stabilité S (jours pour que la probabilité de rappel tombe à 90 %)
//! et une difficulté D (1 à 10). Après chaque révision notée 1 (À revoir) à 4 (Facile),
//! S et D sont mises à jour et la prochaine échéance est choisie pour viser la rétention cible.

pub const DAY_MS: i64 = 86_400_000;
const MINUTE_MS: i64 = 60_000;

/// Paramètres par défaut publiés pour FSRS-4.5.
const W: [f64; 17] = [
    0.4072, 1.1829, 3.1262, 15.4722, 7.2102, 0.5316, 1.0651, 0.0234, 1.616, 0.1544, 1.0824, 1.9813, 0.0953,
    0.2975, 2.2042, 0.2407, 2.9466,
];
const DECAY: f64 = -0.5;
const FACTOR: f64 = 19.0 / 81.0; // de sorte que R(S, S) = 0,9

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    New = 0,
    Learning = 1,
    Review = 2,
    Relearning = 3,
}

impl State {
    pub fn from_i64(v: i64) -> State {
        match v {
            1 => State::Learning,
            2 => State::Review,
            3 => State::Relearning,
            _ => State::New,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CardState {
    pub state: State,
    pub stability: f64,
    pub difficulty: f64,
    pub reps: i64,
    pub lapses: i64,
    pub last_review: Option<i64>,
    pub due: i64,
}

impl CardState {
    pub fn new(now: i64) -> Self {
        Self { state: State::New, stability: 0.0, difficulty: 0.0, reps: 0, lapses: 0, last_review: None, due: now }
    }
}

/// Probabilité de rappel après `elapsed_days` jours pour une stabilité `s`.
pub fn retrievability(elapsed_days: f64, s: f64) -> f64 {
    if s <= 0.0 {
        return 0.0;
    }
    (1.0 + FACTOR * elapsed_days / s).powf(DECAY)
}

/// Intervalle (jours) qui fait tomber la rappel à `retention`.
pub fn interval_days(s: f64, retention: f64) -> f64 {
    s / FACTOR * (retention.powf(1.0 / DECAY) - 1.0)
}

fn init_stability(g: u8) -> f64 {
    W[(g as usize).clamp(1, 4) - 1].max(0.1)
}

fn init_difficulty(g: u8) -> f64 {
    (W[4] - (g as f64 - 3.0) * W[5]).clamp(1.0, 10.0)
}

fn next_difficulty(d: f64, g: u8) -> f64 {
    let d2 = d - W[6] * (g as f64 - 3.0);
    // Retour vers la moyenne (difficulté initiale d'une carte notée « Facile »).
    (W[7] * init_difficulty(4) + (1.0 - W[7]) * d2).clamp(1.0, 10.0)
}

fn stability_after_recall(d: f64, s: f64, r: f64, g: u8) -> f64 {
    let hard_penalty = if g == 2 { W[15] } else { 1.0 };
    let easy_bonus = if g == 4 { W[16] } else { 1.0 };
    s * (W[8].exp() * (11.0 - d) * s.powf(-W[9]) * ((W[10] * (1.0 - r)).exp() - 1.0) * hard_penalty * easy_bonus + 1.0)
}

fn stability_after_forget(d: f64, s: f64, r: f64) -> f64 {
    (W[11] * d.powf(-W[12]) * ((s + 1.0).powf(W[13]) - 1.0) * (W[14] * (1.0 - r)).exp()).min(s)
}

/// Applique une note (1 = À revoir, 2 = Difficile, 3 = Bien, 4 = Facile) au moment `now` (ms).
pub fn review(c: &CardState, rating: u8, now: i64, retention: f64) -> CardState {
    let g = rating.clamp(1, 4);
    let mut n = *c;
    n.reps += 1;
    n.last_review = Some(now);

    let schedule_days = |s: f64| -> i64 {
        let days = interval_days(s, retention).round().clamp(1.0, 36500.0);
        now + days as i64 * DAY_MS
    };

    match c.state {
        State::New => {
            n.stability = init_stability(g);
            n.difficulty = init_difficulty(g);
            match g {
                1 => {
                    n.state = State::Learning;
                    n.due = now + MINUTE_MS;
                }
                2 => {
                    n.state = State::Learning;
                    n.due = now + 6 * MINUTE_MS;
                }
                3 => {
                    n.state = State::Learning;
                    n.due = now + 10 * MINUTE_MS;
                }
                _ => {
                    n.state = State::Review;
                    n.due = schedule_days(n.stability);
                }
            }
        }
        State::Learning | State::Relearning => {
            // Pas d'apprentissage à court terme : on garde S/D et on gradue en « Révision ».
            n.difficulty = next_difficulty(c.difficulty, g);
            match g {
                1 => {
                    n.due = now + 5 * MINUTE_MS;
                }
                2 => {
                    n.due = now + 10 * MINUTE_MS;
                }
                _ => {
                    n.state = State::Review;
                    if g == 4 {
                        n.stability = c.stability.max(init_stability(4));
                    }
                    n.due = schedule_days(n.stability);
                }
            }
        }
        State::Review => {
            let elapsed = c.last_review.map(|t| ((now - t) as f64 / DAY_MS as f64).max(0.0)).unwrap_or(0.0);
            let r = retrievability(elapsed, c.stability);
            n.difficulty = next_difficulty(c.difficulty, g);
            if g == 1 {
                n.lapses += 1;
                n.stability = stability_after_forget(c.difficulty, c.stability, r).max(0.1);
                n.state = State::Relearning;
                n.due = now + 10 * MINUTE_MS;
            } else {
                n.stability = stability_after_recall(c.difficulty, c.stability, r, g);
                n.due = schedule_days(n.stability);
            }
        }
    }
    n
}

/// Aperçu des intervalles pour les 4 boutons (affiché sous chaque bouton : « 10 min », « 4 j »…).
pub fn preview(c: &CardState, now: i64, retention: f64) -> [i64; 4] {
    [1u8, 2, 3, 4].map(|g| review(c, g, now, retention).due - now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_card_good_then_good_grows() {
        let now = 1_700_000_000_000;
        let c = CardState::new(now);
        let a = review(&c, 3, now, 0.9);
        assert_eq!(a.state, State::Learning);
        let b = review(&a, 3, a.due, 0.9);
        assert_eq!(b.state, State::Review);
        let i1 = b.due - a.due;
        let c2 = review(&b, 3, b.due, 0.9);
        let i2 = c2.due - b.due;
        assert!(i2 > i1, "l'intervalle doit croître ({i1} -> {i2})");
        assert!(c2.stability > b.stability);
    }

    #[test]
    fn lapse_reduces_stability() {
        let now = 1_700_000_000_000;
        let mut c = review(&CardState::new(now), 4, now, 0.9);
        for _ in 0..3 {
            c = review(&c, 3, c.due, 0.9);
        }
        let before = c.stability;
        let lapsed = review(&c, 1, c.due, 0.9);
        assert_eq!(lapsed.state, State::Relearning);
        assert!(lapsed.stability < before);
        assert_eq!(lapsed.lapses, 1);
    }

    #[test]
    fn easy_beats_good_beats_hard() {
        let now = 1_700_000_000_000;
        let mut c = review(&CardState::new(now), 4, now, 0.9);
        c = review(&c, 3, c.due, 0.9);
        let p = preview(&c, c.due, 0.9);
        assert!(p[1] < p[2] && p[2] < p[3], "{p:?}");
        assert!(p[0] < p[1]);
    }

    #[test]
    fn retention_at_stability_is_ninety_percent() {
        let r = retrievability(10.0, 10.0);
        assert!((r - 0.9).abs() < 1e-9, "{r}");
        assert!((interval_days(10.0, 0.9) - 10.0).abs() < 1e-9);
    }
}
