//! A19-T1: money amounts and the currency each is in.
//!
//! A `currency` attribute `x` stores its amount in `x` (`NUMERIC(20,6)` for a
//! column provisioned since A19-T1) and its ISO 4217 code in the companion
//! attribute `x_currency`, which provisioning adds beside it. On write the
//! amount is rounded to the decimals of its currency (the `currency` table,
//! migration 0335: KWD, BHD and OMR 3, JPY 0); a write that names no currency
//! gets the deployment's base currency ([`BASE_CURRENCY_SETTING`]).
//!
//! The price of one piece may be finer than anything the currency can pay:
//! 0.045 SAR each is 4,500 for 100,000. An attribute that holds such a price
//! says so with the option `decimals` ([`DECIMALS_OPTION`]) and keeps that
//! many; what a line comes to is rounded to the currency as ever.

use std::str::FromStr;

use rust_decimal::{Decimal, RoundingStrategy};
use serde_json::Value;

/// The suffix of the companion attribute holding an amount's currency code.
pub const CURRENCY_SUFFIX: &str = "_currency";

/// The deployment setting naming the currency an amount without one is in.
pub const BASE_CURRENCY_SETTING: &str = "core.base_currency";

/// The base currency when the setting is unset.
pub const DEFAULT_BASE_CURRENCY: &str = "USD";

/// The column type of a money amount provisioned since A19-T1: 14 integer
/// digits and 6 decimals, enough for every currency's minor unit and for a
/// unit price kept finer than one.
pub const AMOUNT_COLUMN_TYPE: &str = "NUMERIC(20,6)";

/// The option with which a money attribute keeps more decimals than its
/// currency has.
pub const DECIMALS_OPTION: &str = "decimals";

/// The most decimals an amount is kept to: what its column holds.
pub const MOST_DECIMALS: u32 = 6;

/// The companion attribute of the money attribute `field`.
pub fn companion(field: &str) -> String {
    format!("{field}{CURRENCY_SUFFIX}")
}

/// Whether `code` is shaped like an ISO 4217 code: three ASCII capitals.
pub fn is_code(code: &str) -> bool {
    code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase())
}

/// How many decimals an attribute with `options` keeps an amount to: its
/// currency's, or its own where those are more. Pure.
pub fn decimals_kept(options: Option<&Value>, currency: u32) -> u32 {
    options
        .and_then(|o| o.get(DECIMALS_OPTION))
        .and_then(Value::as_u64)
        .and_then(|own| u32::try_from(own).ok())
        .map_or(currency, |own| own.min(MOST_DECIMALS).max(currency))
}

/// The price of one piece as a line keeps it, half away from zero. A carton
/// of 144 for 100 is 0.694444 each. Pure.
pub fn piece_price(price: Decimal) -> Decimal {
    price
        .round_dp_with_strategy(MOST_DECIMALS, RoundingStrategy::MidpointAwayFromZero)
        .normalize()
}

/// An amount as it is printed: thousands apart, with `places` decimals, and
/// with more only where it has them. Pure.
pub fn readable(amount: Decimal, places: u32) -> String {
    let amount = amount.normalize();
    let text = format!("{:.*}", amount.scale().max(places) as usize, amount.abs());
    let (whole, decimals) = text.split_once('.').unwrap_or((&text, ""));
    let mut out = String::with_capacity(text.len() + whole.len() / 3 + 1);
    if amount.is_sign_negative() && !amount.is_zero() {
        out.push('-');
    }
    for (i, digit) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    if !decimals.is_empty() {
        out.push('.');
        out.push_str(decimals);
    }
    out
}

/// `value` (a JSON number) rounded half away from zero to `decimals` places,
/// as a JSON number; `None` when it is not a number. Pure.
pub fn round(value: &Value, decimals: u32) -> Option<Value> {
    let Value::Number(n) = value else {
        return None;
    };
    let text = n.to_string();
    let amount = Decimal::from_str(&text)
        .or_else(|_| Decimal::from_scientific(&text))
        .ok()?;
    let rounded = amount
        .round_dp_with_strategy(decimals, RoundingStrategy::MidpointAwayFromZero)
        .normalize();
    if rounded.scale() == 0
        && let Ok(whole) = i64::try_from(rounded.mantissa())
    {
        return Some(Value::from(whole));
    }
    let as_f64: f64 = rounded.to_string().parse().ok()?;
    serde_json::Number::from_f64(as_f64).map(Value::Number)
}

#[cfg(test)]
mod money_currency {
    use super::*;
    use serde_json::json;

    #[test]
    fn money_currency_rounds_to_three_decimals_for_the_gulf_dinars() {
        assert_eq!(round(&json!(12.34567), 3), Some(json!(12.346)));
        assert_eq!(round(&json!(0.0005), 3), Some(json!(0.001)));
    }

    #[test]
    fn money_currency_rounds_yen_to_whole_units() {
        assert_eq!(round(&json!(1234.5), 0), Some(json!(1235)));
        assert_eq!(round(&json!(1234.49), 0), Some(json!(1234)));
    }

    #[test]
    fn money_currency_rounds_half_away_from_zero_at_two_decimals() {
        assert_eq!(round(&json!(19.995), 2), Some(json!(20)));
        assert_eq!(round(&json!(-2.345), 2), Some(json!(-2.35)));
        assert_eq!(round(&json!(10.1), 2), Some(json!(10.1)));
    }

    #[test]
    fn money_currency_leaves_a_non_number_alone() {
        assert_eq!(round(&json!("12.5"), 2), None);
        assert_eq!(round(&Value::Null, 2), None);
    }

    #[test]
    fn a_price_for_one_piece_keeps_the_decimals_its_field_asks_for() {
        let own = |n: i64| json!({ "decimals": n });
        assert_eq!(decimals_kept(None, 2), 2);
        assert_eq!(decimals_kept(Some(&json!({ "min": 0 })), 2), 2);
        assert_eq!(decimals_kept(Some(&own(6)), 2), 6);
        assert_eq!(
            decimals_kept(Some(&own(1)), 3),
            3,
            "never fewer than the currency"
        );
        assert_eq!(
            decimals_kept(Some(&own(9)), 2),
            6,
            "never more than the column"
        );
        let d = |text: &str| Decimal::from_str(text).unwrap();
        assert_eq!(piece_price(d("100") / d("144")), d("0.694444"));
        assert_eq!(piece_price(d("0.0450")).to_string(), "0.045");
    }

    #[test]
    fn an_amount_is_printed_the_way_people_read_it() {
        let shown = |text: &str, places| readable(Decimal::from_str(text).unwrap(), places);
        assert_eq!(shown("115.000000", 2), "115.00");
        assert_eq!(shown("1234567.5", 2), "1,234,567.50");
        assert_eq!(shown("0.045000", 2), "0.045");
        assert_eq!(shown("100000", 0), "100,000");
        assert_eq!(shown("-1250.10", 2), "-1,250.10");
        assert_eq!(shown("-0.00", 2), "0.00");
        assert_eq!(shown("12.5", 3), "12.500");
    }

    #[test]
    fn money_currency_names_the_companion_and_checks_codes() {
        assert_eq!(companion("amount"), "amount_currency");
        assert!(is_code("KWD"));
        assert!(!is_code("kwd"));
        assert!(!is_code("US"));
        assert!(!is_code("USDT"));
    }
}
