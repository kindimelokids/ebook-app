/**
 * ALL-CAPS words that are code in a spreadsheet course, not English: Excel's function names and the keys a shortcut names.
 * `languageProblem` leaves these out of the count; any other ALL-CAPS word is English and counted. A function name with a digit,
 * a dot or an underscore in it (`LOG10`, `STDEV.S`) is code by its shape and need not be listed here.
 */
export const CODE_WORDS: ReadonlySet<string> = new Set(
  [
    // math and trigonometry
    'ABS ACOS ACOSH ACOT ACOTH AGGREGATE ARABIC ASIN ASINH ATAN ATANH BASE CEILING COMBIN COMBINA COS COSH COT COTH CSC CSCH DECIMAL',
    'DEGREES EVEN EXP FACT FACTDOUBLE FLOOR GCD INT LCM LN LOG MDETERM MINVERSE MMULT MOD MROUND MULTINOMIAL MUNIT ODD PI POWER PRODUCT',
    'QUOTIENT RADIANS RAND RANDARRAY RANDBETWEEN ROMAN ROUND ROUNDDOWN ROUNDUP SEC SECH SEQUENCE SERIESSUM SIGN SIN SINH SQRT SQRTPI',
    'SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ TAN TANH TRUNC',
    // statistics
    'AVEDEV AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS CORREL COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COVAR DEVSQ FORECAST FREQUENCY GEOMEAN',
    'GROWTH HARMEAN INTERCEPT KURT LARGE LINEST LOGEST MAX MAXA MAXIFS MEDIAN MIN MINA MINIFS MODE PEARSON PERCENTILE PERCENTRANK PERMUT',
    'QUARTILE RANK RSQ SKEW SLOPE SMALL STANDARDIZE STDEV STDEVA STDEVP STDEVPA STEYX TREND TRIMMEAN VAR VARA VARP VARPA',
    // logical
    'AND BYCOL BYROW FALSE IF IFERROR IFNA IFS ISOMITTED LAMBDA LET MAKEARRAY MAP NOT OR REDUCE SCAN SWITCH TRUE XOR',
    // text
    'ARRAYTOTEXT ASC CHAR CLEAN CODE CONCAT CONCATENATE DOLLAR EXACT FIND FINDB FIXED LEFT LEFTB LEN LENB LOWER MID MIDB NUMBERVALUE',
    'PROPER REPLACE REPT RIGHT SEARCH SUBSTITUTE TEXT TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TRIM UNICHAR UNICODE UPPER VALUE VALUETOTEXT',
    // date and time
    'DATE DATEDIF DATEVALUE DAY DAYS EDATE EOMONTH HOUR ISOWEEKNUM MINUTE MONTH NETWORKDAYS NOW SECOND TIME TIMEVALUE TODAY',
    'WEEKDAY WEEKNUM WORKDAY YEAR YEARFRAC',
    // lookup and reference
    'ADDRESS AREAS CHOOSE CHOOSECOLS CHOOSEROWS COLUMN COLUMNS DROP EXPAND FILTER FORMULATEXT GETPIVOTDATA GROUPBY HLOOKUP HSTACK',
    'HYPERLINK IMAGE INDEX INDIRECT LOOKUP MATCH OFFSET PIVOTBY ROW ROWS SORT SORTBY TAKE TOCOL TOROW TRANSPOSE UNIQUE VLOOKUP VSTACK',
    'WRAPCOLS WRAPROWS XLOOKUP XMATCH',
    // information
    'CELL INFO ISBLANK ISERR ISERROR ISEVEN ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER ISODD ISREF ISTEXT NA SHEET SHEETS TYPE',
    // financial and database
    'CUMIPMT CUMPRINC DB DDB EFFECT FV IPMT IRR MIRR NOMINAL NPER NPV PMT PPMT PV RATE RRI SLN SYD XIRR XNPV',
    'DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSUM',
    // web
    'ENCODEURL FILTERXML WEBSERVICE',
    // keys
    'ALT BACKSPACE CMD CTRL DEL DELETE END ENTER ESC FN HOME INS INSERT PGDN PGUP SHIFT SPACE SPACEBAR TAB',
  ].flatMap((line) => line.split(' ')),
);

/**
 * The keywords of the programming languages a course may teach (Python, JavaScript). Inside a line of code they are code, so they
 * do not make a run of English words there: `for item in items: print(item)` is code, not the English "for item in items".
 * Outside a line of code nothing here is left out: `in`, `for` or `not` in an English sentence are English.
 */
export const PROGRAM_WORDS: ReadonlySet<string> = new Set(
  [
    // Python
    'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda',
    'None nonlocal not or pass raise return True try while with yield',
    // JavaScript
    'case catch const debugger default delete do export extends false function instanceof let new null of super switch this throw',
    'true typeof undefined var void',
  ].flatMap((line) => line.split(' ')),
);

/** The values a program writes as a word: a text of only one of these (an MCQ option `None`, `undefined`) is code. */
export const PROGRAM_VALUES: ReadonlySet<string> = new Set(['True', 'False', 'None', 'true', 'false', 'null', 'undefined', 'NaN']);
