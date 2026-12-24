//! Days and months of the Gregorian calendar in words, in the product's two
//! languages.

use chrono::{Datelike, NaiveDate, Weekday};

const MONTHS_AR: [&str; 12] = [
    "يناير",
    "فبراير",
    "مارس",
    "أبريل",
    "مايو",
    "يونيو",
    "يوليو",
    "أغسطس",
    "سبتمبر",
    "أكتوبر",
    "نوفمبر",
    "ديسمبر",
];

const MONTHS_EN: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// A month's name: Arabic for `lang` "ar", English otherwise. `None` for a
/// month outside 1 to 12.
pub fn month_name(month: u32, lang: &str) -> Option<&'static str> {
    let names = if lang == "ar" { &MONTHS_AR } else { &MONTHS_EN };
    names
        .get(usize::try_from(month.checked_sub(1)?).ok()?)
        .copied()
}

/// A weekday's name: Arabic for `lang` "ar", English otherwise.
pub fn weekday_name(day: Weekday, lang: &str) -> &'static str {
    let (ar, en) = match day {
        Weekday::Sun => ("الأحد", "Sunday"),
        Weekday::Mon => ("الاثنين", "Monday"),
        Weekday::Tue => ("الثلاثاء", "Tuesday"),
        Weekday::Wed => ("الأربعاء", "Wednesday"),
        Weekday::Thu => ("الخميس", "Thursday"),
        Weekday::Fri => ("الجمعة", "Friday"),
        Weekday::Sat => ("السبت", "Saturday"),
    };
    if lang == "ar" { ar } else { en }
}

/// A day in words: "Tuesday 3 November 2026", "الثلاثاء 3 نوفمبر 2026".
pub fn long_day(day: NaiveDate, lang: &str) -> String {
    format!(
        "{} {} {} {}",
        weekday_name(day.weekday(), lang),
        day.day(),
        month_name(day.month(), lang).unwrap_or_default(),
        day.year()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_in_both_languages() {
        let day = NaiveDate::from_ymd_opt(2026, 11, 3).expect("a day");
        assert_eq!(long_day(day, "en"), "Tuesday 3 November 2026");
        assert_eq!(long_day(day, "ar"), "الثلاثاء 3 نوفمبر 2026");
        assert_eq!(month_name(0, "en"), None);
        assert_eq!(month_name(13, "ar"), None);
    }
}
