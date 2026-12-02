"""Bazzy Video — demo catalog seed.

Runs at API startup when SEED_DEMO=true (or by default in SQLite preview mode)
and any demo title (matched by slug) is missing. Safe to leave on: it adds missing
demo titles, and takes the old made-up demo titles off the site (status takedown,
nothing deleted) while they still point at the test streams. Nothing else changes.

Demo logins (password for all: bazzydemo):
  demo@bazzy.tv       viewer, 5,000 credits
  classics@bazzy.tv   filmmaker account that "owns" the demo catalog (public-domain / CC films)
  admin@bazzy.tv      admin
"""
import os
import uuid
from urllib.parse import quote
from datetime import datetime, timedelta, timezone

import structlog
from sqlalchemy import select, text

from app.core.security import hash_password
from app.db.database import AsyncSessionLocal, engine
from app.models.models import (
    Title, User, UserRole, FilmmakerProfile, ContentCategory, ContentStatus,
)

logger = structlog.get_logger()

DEMO_PASSWORD = "bazzydemo"

STREAM_A = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
STREAM_B = "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8"

IA = "https://archive.org/download"
IA_IMG = "https://archive.org/services/img"

# Real films that are free to stream: public domain in the US, or Creative Commons (Blender's open
# movies, credited in the synopsis). They play straight from the Internet Archive's copies: nothing is
# downloaded or stored on B2. Columns:
# (title, category, year, minutes, editorial, fan, views, synopsis, video URL, archive.org item for the poster)
CATALOG = [
    ("Night of the Living Dead", "horror", 1968, 96, 0.95, 0.92, 18420,
     "Seven strangers barricade themselves in a Pennsylvania farmhouse as the dead begin to walk. "
     "George A. Romero's first film, and the one that invented the modern zombie. Public domain.",
     f"{IA}/Night.Of.The.Living.Dead_1080p/NightOfTheLivingDead_iPhone.mp4", "Night.Of.The.Living.Dead_1080p"),
    ("Carnival of Souls", "horror", 1962, 78, 0.85, 0.86, 9875,
     "After surviving a car crash, a church organist moves to a new town and keeps seeing a pale man "
     "no one else can see. Herk Harvey's eerie one-off, scored entirely on organ. Public domain.",
     f"{IA}/CarnivalOfSouls_823/MoviePowderPresentsCarnivalOfSouls.mp4", "CarnivalOfSouls_823"),
    ("Detour", "crime", 1945, 68, 0.90, 0.88, 12310,
     "A nightclub pianist hitchhikes to Los Angeles to reach his girl, and one bad break leads to the next. "
     "Edgar G. Ulmer's six-day poverty-row noir. Public domain.",
     f"{IA}/Detour/Detour.mp4", "Detour"),
    ("D.O.A.", "crime", 1950, 83, 0.80, 0.86, 11204,
     "An accountant walks into a police station to report a murder: his own. He's been poisoned and has "
     "days to find out who did it. With a jazz club scene that swings. Public domain.",
     f"{IA}/doa-1950_202506/DOA%201950.ia.mp4", "doa-1950_202506"),
    ("His Girl Friday", "comedy", 1940, 92, 0.90, 0.90, 21033,
     "A newspaper editor will do anything to stop his star reporter, who is also his ex-wife, from "
     "remarrying. Cary Grant and Rosalind Russell at full speed. Public domain.",
     f"{IA}/HisGirlFriday-1940/CaryGrant-1940-HisGirlFriday.mp4", "HisGirlFriday-1940"),
    ("The Little Shop of Horrors", "comedy", 1960, 72, 0.70, 0.79, 6120,
     "A clumsy flower-shop clerk raises a plant with a taste for blood. Roger Corman's two-day cult comedy, "
     "with a young Jack Nicholson. Public domain.",
     f"{IA}/the-little-shop-of-horrors/The%20Little%20Shop%20Of%20Horrors.mp4", "the-little-shop-of-horrors"),
    ("St. Louis Blues", "documentary", 1929, 16, 0.75, 0.84, 8930,
     "Bessie Smith, the Empress of the Blues, in her only film: a speakeasy, a heartbreak and W. C. Handy's "
     "song. This print is colorized. Public domain.",
     f"{IA}/st-louis-blues-1929/st-louis-blues-1929.ia.mp4", "st-louis-blues-1929"),
    ("Black and Tan", "documentary", 1929, 19, 0.70, 0.82, 7788,
     "Duke Ellington and his Cotton Club Orchestra in their first film, playing Black and Tan Fantasy for "
     "a dancer, Fredi Washington. Public domain.",
     f"{IA}/black-and-tan_1929/black-and-tan_1929.ia.mp4", "black-and-tan_1929"),

    # True crime: films and TV drawn from real cases
    ("The Hitch-Hiker", "crime", 1953, 71, 0.88, 0.87, 10480,
     "Two friends on a fishing trip pick up a hitchhiker who turns out to be a killer on the run, and he "
     "forces them across Mexico at gunpoint. Based on Billy Cook's real 1950 murder spree. Ida Lupino "
     "directed it, the first American noir directed by a woman. Public domain.",
     f"{IA}/Hitch_Hiker/Hitch-Hiker.mp4", "Hitch_Hiker"),
    ("He Walked by Night", "crime", 1948, 79, 0.82, 0.84, 7215,
     "Los Angeles detectives hunt a cop killer who knows police methods better than they do, all the way "
     "into the city's storm drains. Based on the real Erwin Walker case. It inspired Jack Webb to "
     "create Dragnet. Public domain.",
     f"{IA}/He_Walked_By_Night.avi/He_Walked_By_Night.mp4", "He_Walked_By_Night.avi"),
    ("The St. Louis Bank Robbery", "crime", 1959, 89, 0.72, 0.78, 5390,
     "A young Steve McQueen plays the getaway driver for a crew planning a bank job that goes wrong. "
     "Based on a real 1953 holdup and shot on location in St. Louis. Public domain.",
     f"{IA}/Saint_Louis_Bank_Robbery/Saint_Louis_Bank_Robbery.mp4", "Saint_Louis_Bank_Robbery"),
    ("Dragnet: The Human Bomb", "vintage_tv", 1951, 26, 0.76, 0.81, 6044,
     "Sgt. Joe Friday and the LAPD have a bomb threat on their hands, and time is short. The first TV "
     "episode of Dragnet, the show that adapted real cases from LAPD files. Public domain.",
     f"{IA}/Dragnet1951/Dragnet/Season%201/Dragnet%20%281951%29%20-%20S01E01%20-%20The%20Human%20Bomb.mp4",
     "Dragnet1951"),
    ("Racket Squad: The Salted Mine", "vintage_tv", 1951, 25, 0.68, 0.76, 3870,
     "Capt. John Braddock helps an old friend who was swindled by the owners of a fake mine. A 1950s TV "
     "series built from real fraud cases, a con-artist casebook. Public domain.",
     f"{IA}/RacketSquadTheSaltedMine1951/RacketSquad-TheSaltedMine.mp4", "RacketSquadTheSaltedMine1951"),

    # Mystery and noir
    ("Charade", "crime", 1963, 113, 0.92, 0.93, 19860,
     "After her husband is murdered, Audrey Hepburn is chased across Paris by men after his stolen "
     "fortune, and she can't tell whether Cary Grant is on her side. Stanley Donen's thriller with a "
     "Henry Mancini score. Public domain.",
     f"{IA}/charade_202604/Charade.ia.mp4", "charade_202604"),
    ("The Lodger", "crime", 1927, 71, 0.80, 0.80, 6630,
     "A killer called the Avenger is stalking blonde women in fog-bound London, and a family starts to "
     "suspect their strange new lodger. Hitchcock's first thriller, inspired by Jack the Ripper. "
     "Silent. Public domain.",
     f"{IA}/TheLodgerAStoryOfTheLondonFog_579/TheLodger-AStoryOfTheLondonFog1927AlfredHitchcock_512kb.mp4",
     "TheLodgerAStoryOfTheLondonFog_579"),
    ("Sherlock Holmes: The Red-Headed League", "vintage_tv", 1954, 26, 0.74, 0.82, 5120,
     "A pawnbroker is paid to copy out the encyclopedia for a league of red-haired men. Holmes knows "
     "nobody pays for that. With Ronald Howard as Holmes in the 1954 TV series. Public domain.",
     f"{IA}/SherlockHolmes1954/Sherlock%20Holmes%2011%20Red%20Headed%20League.mp4", "SherlockHolmes1954"),
    ("Scarlet Street", "crime", 1945, 103, 0.88, 0.85, 8770,
     "A meek cashier and Sunday painter, played by Edward G. Robinson, falls for a con woman and her "
     "boyfriend, and they take him for everything. Fritz Lang at his darkest. Public domain.",
     f"{IA}/ScarletStreet/Scarlet_Street.mp4", "ScarletStreet"),
    ("The Stranger", "crime", 1946, 95, 0.85, 0.84, 9310,
     "A war-crimes investigator tracks a Nazi fugitive to a quiet Connecticut town, where he is living as "
     "a schoolteacher. Orson Welles directs and plays the fugitive. Public domain.",
     f"{IA}/TheStranger_0/The_Stranger.mp4", "TheStranger_0"),
    ("Kansas City Confidential", "crime", 1952, 99, 0.80, 0.83, 7480,
     "An ex-con delivery driver is framed for an armored-car robbery and follows the masked crew to "
     "Mexico to clear his name. Public domain.",
     f"{IA}/Kansas_City_Confidential_1952/Kansas_City_Confidential_1952.mp4", "Kansas_City_Confidential_1952"),
    ("Quicksand", "crime", 1950, 79, 0.70, 0.77, 4960,
     "A mechanic borrows $20 from the till to take a girl out, and one cover-up leads to the next. "
     "With Mickey Rooney and Peter Lorre. Public domain.",
     f"{IA}/Quicksand_clear/Quicksand.mp4", "Quicksand_clear"),
    ("Suddenly", "crime", 1954, 75, 0.74, 0.79, 6210,
     "Hired gunmen take a family hostage in a small town on the route the President's train will "
     "take. Frank Sinatra plays against type as their leader. Public domain.",
     f"{IA}/suddenly/suddenly.mp4", "suddenly"),
    ("The Strange Love of Martha Ivers", "crime", 1946, 116, 0.82, 0.83, 6880,
     "A death the three of them shared as children comes back to haunt them as adults. With Barbara "
     "Stanwyck and Van Heflin, and Kirk Douglas in his first film. Public domain.",
     f"{IA}/Martha_Ivers_movie/Strange_Love_Martha_Ivers.mp4", "Martha_Ivers_movie"),
    ("The Big Combo", "crime", 1955, 87, 0.80, 0.81, 5730,
     "A detective's obsession with bringing down a mob boss nearly destroys him. John Alton's "
     "cinematography makes it one of the best-looking noirs ever shot. Public domain.",
     f"{IA}/The_Big_Combo_1955/Big_Combo_1955.mp4", "The_Big_Combo_1955"),

    # Documentaries
    ("Nanook of the North", "documentary", 1922, 78, 0.85, 0.80, 7020,
     "A year with an Inuit family in the Canadian Arctic: hunting, fishing and building an igloo. "
     "Robert Flaherty's film is often called the first feature-length documentary. Public domain.",
     f"{IA}/nanookOfTheNorth1922/NanookOfTheNorth1922.mp4", "nanookOfTheNorth1922"),
    ("Häxan", "documentary", 1922, 105, 0.82, 0.83, 8140,
     "Witchcraft through the ages: part history lecture, part staged nightmare. Benjamin Christensen's "
     "Swedish-Danish docu-horror, in a tinted, subtitled print. Public domain.",
     f"{IA}/Haxan_tinted_and_subtitled/Haxan_512kb.mp4", "Haxan_tinted_and_subtitled"),
    ("The Battle of San Pietro", "documentary", 1945, 38, 0.80, 0.79, 4380,
     "John Huston's combat footage of the fight for an Italian village. The Army hesitated to show it "
     "because it was too honest about the cost. A US government film. Public domain.",
     f"{IA}/battle_of_san_pietro/battle_of_san_pietro_512kb.mp4", "battle_of_san_pietro"),
    ("Man with a Movie Camera", "documentary", 1929, 68, 0.88, 0.82, 6590,
     "One day in a Soviet city, from dawn to dusk, cut like a piece of music with no title cards and no "
     "story. Dziga Vertov's experiment still looks modern. Public domain.",
     f"{IA}/ChelovekskinoapparatomManWithAMovieCamera/Chelovek_s_kino-apparatom_512kb.mp4",
     "ChelovekskinoapparatomManWithAMovieCamera"),
    ("The Plow That Broke the Plains", "documentary", 1936, 25, 0.72, 0.74, 3310,
     "How the Great Plains were farmed into the Dust Bowl. Pare Lorentz's US government film, with a "
     "score by Virgil Thomson. Public domain.",
     f"{IA}/plow_that_broke_the_plains/plow_that_broke_the_plains.mp4", "plow_that_broke_the_plains"),
    ("Tears of Steel", "new_releases", 2012, 12, 0.60, 0.74, 4310,
     "In a ruined Amsterdam, a group of scientists try to save the world by replaying one broken-up "
     "relationship. Live action and effects from the Blender Foundation. "
     "(CC) Blender Foundation | mango.blender.org, licensed CC BY 3.0.",
     f"{IA}/Tears-of-Steel/tears_of_steel_720p.mp4", "Tears-of-Steel"),
    ("Sintel", "new_releases", 2010, 15, 0.55, 0.80, 5402,
     "A girl searches a hostile world for the baby dragon she raised. An animated short from the Blender "
     "Foundation. (CC) Blender Foundation | durian.blender.org, licensed CC BY 3.0.",
     f"{IA}/sintel-open-movie-by-blender/Sintel%20-%20Open%20Movie%20by%20Blender~1.ia.mp4",
     "sintel-open-movie-by-blender"),
]

# Made-up demo titles from earlier versions. They are taken off the site (not deleted) when they
# still point at the two test streams, so a real upload that reused a name is never touched.
# ── Full TV seasons ──────────────────────────────────────────────────────────────
# Every public-domain episode of three 1950s crime shows on the Internet Archive. Each episode is its
# own title, named "<Show>: <Episode>" and tagged "tv" plus the show, so the site can group them.
# Episode synopses describe the show, not the plot, so nothing about an episode is made up.
SERIES_TAGS = {"Dragnet": "dragnet", "Sherlock Holmes": "sherlock-holmes", "Racket Squad": "racket-squad",
               "One Step Beyond": "one-step-beyond"}

DRAGNET_EPISODES = [  # (season, episode, title); this archive item holds the public-domain episodes only
    (1, 1, "The Human Bomb"), (1, 2, "The Big Actor"), (1, 5, "The Big Cast"), (1, 11, "The Big September Man"),
    (1, 12, "The Big Phone Call"), (1, 13, "The Big Chasing"), (1, 14, "The Big Lamp"),
    (2, 1, "The Big Jump"), (2, 2, "The Big Sorrow"), (2, 4, "The Big Seventeen"),
    (2, 7, "The Big .22 Rifle for Christmas"), (2, 9, "The Big Grandma"), (2, 11, "The Big Show"),
    (2, 14, "The Big Hate"), (2, 18, "The Big Run"), (2, 19, "The Big Break"), (2, 20, "The Big Light"),
    (2, 22, "The Big Test"), (2, 26, "The Big Frank"), (2, 27, "The Big Lease"), (2, 28, "The Big Hands"),
    (2, 32, "The Big Barrette"), (2, 33, "The Big Dance"),
    (3, 4, "The Big Betty"), (3, 16, "The Big Thief"), (3, 19, "The Big Trunk"), (3, 22, "The Big Ham"),
    (3, 24, "The Big Children"), (3, 27, "The Big Winchester"), (3, 28, "The Big Shoplift"),
    (3, 29, "The Big Hit-Run Killer"), (3, 31, "The Big Girl"), (3, 34, "The Big Frame"), (3, 35, "The Big Plant"),
    (4, 1, "The Big Producer"), (4, 2, "The Big Fraud"), (4, 3, "The Big Crime"), (4, 4, "The Big Pair"),
    (4, 8, "The Big Bar"), (4, 9, "The Big Present"), (4, 12, "The Big New Year"), (4, 18, "The Big Rod"),
    (5, 3, "The Big No Rain"), (5, 4, "The Big Lift"), (5, 6, "The Big Gap"), (5, 7, "The Big Look"),
    (5, 9, "The Big Bird"), (5, 11, "The Big Smoke"), (5, 12, "The Big Bounce"), (5, 13, "The Big Shot"),
    (5, 23, "The Big Child"), (5, 34, "The Big Deal"), (5, 35, "The Big Wish"),
    (6, 12, "The Big Doting Mother"), (7, 28, "The Big War"), (8, 4, "The Big Oskar"),
]

SHERLOCK_EPISODES = [  # (number, archive file name, display title); the whole 1954 series is public domain
    (1, "The Case of the Cunningham Heritage", None), (2, "The Case Of Lady Beryl", "The Case of Lady Beryl"),
    (3, "The Case of the Pennsylvania Gun", None), (4, "The Case Of The Texas Cowgirl", None),
    (5, "The Case Of The Belligerent Ghost", None), (6, "The Case Of The Shy Ballerina", None),
    (7, "The Case Of The Winthrop Legend", None), (8, "The Case Of The Blind Man's Bluff", None),
    (9, "The Case Of Harry Crocker", None), (10, "Mother Hubbard", "The Mother Hubbard Case"),
    (11, "Red Headed League", "The Red-Headed League"), (12, "Shoeless Engineer", "The Shoeless Engineer"),
    (13, "Split Ticket", "The Split Ticket"), (14, "French Interpreter", "The French Interpreter"),
    (15, "Singing Violin", "The Singing Violin"),
    (16, "The Case Of The Greystone Insription", "The Case of the Greystone Inscription"),
    (17, "The Case Of The Laughing Mummy", None), (18, "The Case Of The Thistle Killer", None),
    (19, "The Case Of The Vanished Detective", None), (20, "The Case Of The Careless Suffragette", None),
    (21, "The Case Of The Reluctant Carpenter", None), (22, "The Case Of The Deadly Prophecy", None),
    (23, "The Case Of The Deadly Pudding", None), (24, "The Case Of The Night Train Riddle", None),
    (25, "The Case Of The Violent Suitor", None), (26, "The Case Of The Baker Street Nursemaids", None),
    (27, "The Case Of The Perfect Husband", None), (28, "The Case Of The Jolly Hangman", None),
    (29, "The Case Of The Impostor Mystery", None), (30, "The Case Of The Eiffel Tower", None),
    (31, "The Case Of The Exhumed Client", None), (32, "The Case Of The Impromptu Performance", None),
    (33, "The Case of the Baker Street Bachelors", None), (34, "The Case of the Royal Murder", None),
    (35, "The Case of the Haunted Gainsborough", None), (36, "The Case of the Neurotic Detective", None),
    (37, "The Case of the Unlucky Gambler", None), (38, "The Case of the Diamond Tooth", None),
    (39, "The Case of the Tyrant's Daughter", None),
]

RACKET_SQUAD_EPISODES = [  # (title, year, minutes, archive item, file); each episode is its own archive item
    ("The Salted Mine", 1951, 25, "RacketSquadTheSaltedMine1951", "RacketSquad-TheSaltedMine.mp4"),
    ("Blessed Expense", 1951, 25, "Blessed_Expense--Racket_Squad", "Blessed_Expense--Racket_Squad.mp4"),
    ("Babies for Sale", 1951, 25, "Babies_for_Sale--Racket_Squad", "Babies_for_Sale--Racket_Squad.mp4"),
    ("Pick a Number", 1951, 25, "Pick_a_Number--Racket_Squad", "Pick_a_Number--Racket_Squad.mp4"),
    ("Accidentally on Purpose", 1951, 26, "RacketSquadAccidentallyOnPurpose", "RacketSquad-accidentallyOnPurpose.mp4"),
    ("Sure Thing", 1951, 24, "Sure_Thing--Racket_Squad", "Sure_Thing--Racket_Squad.mp4"),
    ("The Raccoon Hunt", 1952, 23, "RacketSquad-RaccoonHunt", "RacketSquad-RaccoonHunt2x05.mp4"),
    ("Take a Little, Leave a Little", 1951, 26, "RacketSquadTakeALittleLeaveALittle", "RacketSquad-takeALittleLeaveALittle.mp4"),
    ("The Knockout", 1951, 27, "RacketSquadTheKnockOut", "RacketSquad-theKnockout.mp4"),
    ("The Case of the Miracle Mud", 1952, 26, "racket-squad-s-02-e-03-the-case-of-the-miracle-mud",
     "Racket Squad S02 E03 The Case of the Miracle Mud.mp4"),
    ("His Brother's Keeper", 1953, 26, "RacketSquadHisBrothersKeeper1953", "Racket Squad His Brother's Keeper (1953).mp4"),
    ("The Long Shot", 1951, 26, "RacketSquadTheLongShot", "RacketSquad-theLongShot.mp4"),
    ("The Family Tree", 1951, 25, "RacketSquadTheFamilyTree", "RacketSquad-familyTree.mp4"),
    ("The Soft Touch", 1951, 24, "RacketSquadTheSoftTouch", "RacketSquad-theSoftTouch.mp4"),
    ("The Case of the Hearse Chaser", 1951, 29, "RacketSquadTheCaseOfTheHearseChaser", "RacketSquad-theHearseChaser.mp4"),
    ("Sales Value", 1951, 27, "RacketSquadSaleValue", "RacketSquad-salesValue.mp4"),
    ("The Bill of Sale Racket", 1951, 26, "RacketSquadTheBillOfSaleRacket", "RacketSquad-theBillOfSaleRacket.mp4"),
    ("The Christmas Caper", 1951, 26, "RacketSquad-TheChristmasCaper", "RacketSquad-TheChristmasCaper.mp4"),
    ("Staff of Life", 1951, 26, "Staff_of_Life--Racket_Squad", "Staff_of_Life--Racket_Squad.mp4"),
    ("Anyone Can Be a Sucker", 1951, 26, "RacketSquadAnyoneCanBeASucker", "RacketSquad-anyoneCanBeASucker.mp4"),
    ("The Case of the Dancing Lady", 1951, 25, "RacketSquadTheCaseOfTheDancingLady", "RacketSquad-theDancingLady.mp4"),
    ("The Home Wreckers", 1951, 24, "RacketSquadTheHomeWreckers", "racketsquad-thehomewreckers.mp4"),
    ("The Strange Case of James Doyle", 1951, 26, "RacketSquadTheStrangeCaseOfJamesDoyle",
     "RacketSquad-theStrangeCaseOfJamesDoyle.mp4"),
    ("A Place for Grandma", 1951, 29, "RacketSquadAPlaceForGrandma", "RacketSquad-aPlaceForGrandma.mp4"),
    ("The Case of the Two Little Country Girls", 1951, 26, "RacketSquadTheCaseOfTheTwoLittleCountryGirls",
     "RacketSquad-theCaseOfTheTwoLittleCountryGirls.mp4"),
    ("Check and Double Check", 1952, 29, "RacketSquad-CheckAndDoubleCheck1952", "Racket_Squad_Check_double_Check_09_04_1952.mp4"),
    ("Kite High", 1951, 26, "RacketSquadKiteHigh", "RacketSquad-kiteHigh.mp4"),
    ("The Elephant in Stockings", 1951, 24, "RacketSquadTheElephantInStockings", "Racketsquad-theElephantInStockings.mp4"),
    ("The Case of the Matchmaker", 1951, 26, "RacketSquadTheCaseOfTheMatchmaker", "RacketSquad-theCaseOfTheMatchmaker.mp4"),
    ("Desperate Money", 1951, 26, "RacketSquadDesperateMoney", "RacketSquad-desperateMoney.mp4"),
    ("Romance Unlimited", 1951, 26, "Romance_Unlimited--Racket_Squad", "Romance_Unlimited--Racket_Squad.mp4"),
    ("The System", 1951, 26, "RacketSquadTheSystem", "RacketSquad-theSystem.mp4"),
]


ONE_STEP_BEYOND_SEASONS = {  # season: (archive item, [episode titles in order]); all three seasons, 1959-61
    1: ("one-step-beyond-season-1-1959", [
        "The Bride Possessed", "Night of April 14th", "Emergency Only", "The Dark Room", "12 Hours to Live",
        "Epilogue", "The Dream", "Premonition", "The Dead Part of the House", "The Vision", "The Devil's Laughter",
        "The Return of Mitchell Campion", "The Navigator", "The Secret", "The Aerialist", "The Burning Girl",
        "The Haunted U-Boat", "The Image of Death", "The Captain's Guests", "Echo", "Front Runner"]),
    2: ("one-step-beyond-season-2", [
        "Delusion", "Ordeal on Locust Street", "Brainwave", "Doomsday", "The Night of the Kill", "The Inheritance",
        "The Open Window", "Message from Clara", "Forked Lightning", "Reunion", "Dead Ringer", "The Stone Cutter",
        "Father Image", "Make Me Not a Witch", "The Hand", "The Justice Tree", "Earthquake", "Forests of the Night",
        "Call from Tomorrow", "Who are You", "The Day the World Wept", "The Lovers", "Vanishing Point", "The Mask",
        "The Haunting", "The Explorer", "The Clown", "I Saw You Tomorrow", "Encounter",
        "The Peter Hurkos Story (Part 1)", "The Peter Hurkos Story (Part 2)", "Delia", "The Visitor", "Gypsy",
        "Contact", "The Lonely Room", "The House of the Dead", "Goodbye Grandpa", "The Storm"]),
    3: ("one-step-beyond-season-3", [
        "Tidal Wave", "Anniversary of a Murder", "The Death Waltz", "The Return", "If You See Sally",
        "Moment of Hate", "To Know the End", "The Trap", "The Voice", "The Promise", "Tonight at 12.17",
        "Where Are They", "Legacy of Love", "Rendezvous", "The Executioner", "The Last Round", "Dead Man's Tale",
        "The Sacred Mushroom", "The Gift", "Person Unknown", "Night of Decision", "The Stranger", "Justice",
        "The Face", "The Room Upstairs", "Signal Received", "The Confession", "The Avengers", "The Prisoner",
        "Blood Flower", "The Sorcerer", "The Villa", "Midnight", "The Tiger", "Nightmare", "Eye Witness"]),
}


# name -> (show tag, season, episode). Season 0 means the show is listed as one run of episodes.
SERIES_META = {}


def _series_rows():
    rows = []
    for s, e, ep in DRAGNET_EPISODES:
        f = quote(f"Dragnet/Season {s}/Dragnet (1951) - S{s:02d}E{e:02d} - {ep}.mp4")
        rows.append((f"Dragnet: {ep}", "vintage_tv", 1950 + s, 26, 0.74, 0.80, 3000 + (s * 97 + e * 31) % 2500,
                     f"Dragnet, season {s}, episode {e}. Sgt. Joe Friday and the LAPD work a case adapted "
                     "from real police files. Public domain.",
                     f"{IA}/Dragnet1951/{f}", "Dragnet1951"))
        SERIES_META[f"Dragnet: {ep}"] = ("dragnet", s, e)
    for n, fname, title in SHERLOCK_EPISODES:
        f = quote(f"Sherlock Holmes {n:02d} {fname}.mp4")
        rows.append((f"Sherlock Holmes: {title or fname.replace(' Of ', ' of ').replace(' The ', ' the ')}",
                     "vintage_tv", 1954, 26, 0.72, 0.80, 2500 + (n * 61) % 2200,
                     f"Sherlock Holmes (1954), episode {n}. Ronald Howard as Holmes and H. Marion Crawford as "
                     "Dr. Watson, filmed in France. Public domain.",
                     f"{IA}/SherlockHolmes1954/{f}", "SherlockHolmes1954"))
        SERIES_META[rows[-1][0]] = ("sherlock-holmes", 1, n)
    for i, (ep, year, mins, item, fname) in enumerate(RACKET_SQUAD_EPISODES):
        rows.append((f"Racket Squad: {ep}", "vintage_tv", year, mins, 0.66, 0.76, 2000 + (i * 73) % 1800,
                     "Racket Squad: Capt. John Braddock exposes a con game. The series was built from real "
                     "fraud cases, to warn viewers. Public domain.",
                     f"{IA}/{item}/{quote(fname)}", item))
        SERIES_META[rows[-1][0]] = ("racket-squad", 0, i + 1)
    for season, (item, titles) in ONE_STEP_BEYOND_SEASONS.items():
        for e, ep in enumerate(titles, 1):
            gap = "  " if (season, e) == (2, 1) else " "  # that one archive file name has a double space
            f = quote(f"One Step Beyond{gap}- s{season:02d}e{e:02d} - {ep}.mp4")
            rows.append((f"One Step Beyond: {ep}", "vintage_tv", 1958 + season, 26, 0.74, 0.80,
                         2600 + (season * 89 + e * 47) % 2400,
                         f"One Step Beyond, season {season}, episode {e}. John Newland hosts and directs tales of "
                         "the unexplained, each presented as drawn from a real, documented case. Public domain.",
                         f"{IA}/{item}/{f}", item))
            SERIES_META[rows[-1][0]] = ("one-step-beyond", season, e)
    return rows


# Add the episodes, skipping any title already in CATALOG (matched by slug).
_have = {"".join(c if c.isalnum() else "-" for c in r[0].lower().replace("'", "")).strip("-").replace("--", "-")
         for r in CATALOG}
for _r in _series_rows():
    if "".join(c if c.isalnum() else "-" for c in _r[0].lower().replace("'", "")).strip("-").replace("--", "-") not in _have:
        CATALOG.append(_r)


RETIRED = [
    "Second Line Sunday", "Frenchmen Street", "Bayou After Dark", "The Ninth Ward Ledger",
    "Sound of the Crescent", "Last Call at Tipitina's", "Magnolia & Mercy", "Cold Case Carnival",
    "The Lantern Keeper", "Studio Rats", "Streetcar Nights", "Paper Krewe", "Second Liners Anonymous",
    "Beignets for Breakfast",
]


def _tags(name: str, cat: str, year: int) -> list:
    tags = [cat, "classic" if year < 2000 else "open movie"]
    if name in SERIES_META:
        show, season, ep = SERIES_META[name]
        tags += ["tv", show, f"season-{season}", f"ep-{ep:03d}"]
    return tags


def _slug(s: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in s.lower().replace("'", "")).strip("-").replace("--", "-")


async def seed_demo_catalog() -> None:
    # Seed by default in SQLite (preview) mode, or when SEED_DEMO=true
    is_sqlite = str(engine.url).startswith("sqlite")
    seed_env = os.getenv("SEED_DEMO", "").lower()
    if not is_sqlite and seed_env not in ("1", "true", "yes"):
        return

    async with AsyncSessionLocal() as db:
        if not is_sqlite:
            # Several API workers start at once: let one seed at a time.
            # Held until this session's transaction commits or rolls back.
            await db.execute(text("SELECT pg_advisory_xact_lock(4242002)"))
        # Add any demo titles that are missing (by slug), so titles added to
        # CATALOG later also reach databases seeded by an earlier version.
        retired = (await db.execute(
            select(Title).where(
                Title.slug.in_([_slug(n) for n in RETIRED]),
                Title.hls_manifest_url.in_([STREAM_A, STREAM_B]),
                Title.status == ContentStatus.LIVE,
            )
        )).scalars().all()
        for t in retired:
            t.status = ContentStatus.TAKEDOWN
        if retired:
            logger.info("bazzy_video.demo_retired", titles=len(retired))

        # Keep every TV episode in Vintage TV Series with its show, season and episode tags,
        # including episodes seeded by earlier versions (they were filed under Crime, untagged).
        by_slug = {_slug(row[0]): row for row in CATALOG if row[0] in SERIES_META}
        synced = 0
        for t in (await db.execute(select(Title).where(Title.slug.in_(list(by_slug))))).scalars().all():
            row = by_slug[t.slug]
            want = _tags(row[0], row[1], row[2])
            if t.category != ContentCategory.VINTAGE_TV or list(t.tags or []) != want:
                t.category = ContentCategory.VINTAGE_TV
                t.tags = want
                synced += 1
        if synced:
            logger.info("bazzy_video.vintage_tv_synced", titles=synced)

        existing_slugs = set((await db.execute(select(Title.slug))).scalars())
        if all(_slug(row[0]) in existing_slugs for row in CATALOG):
            await db.commit()
            return  # already seeded

        now = datetime.now(timezone.utc)

        async def get_or_create_user(email, name, role, credits=0):
            existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
            if existing:
                return existing
            u = User(id=str(uuid.uuid4()), email=email,
                     hashed_password=hash_password(DEMO_PASSWORD),
                     display_name=name, role=role, credit_balance=credits)
            db.add(u)
            return u

        await get_or_create_user("demo@bazzy.tv", "Demo Viewer", UserRole.VIEWER, credits=5000)
        await get_or_create_user("admin@bazzy.tv", "Bazzy Admin", UserRole.ADMIN)
        fm_user = await get_or_create_user("classics@bazzy.tv", "Bazzy Classics", UserRole.FILMMAKER)
        await db.flush()

        fm = (await db.execute(
            select(FilmmakerProfile).where(FilmmakerProfile.user_id == fm_user.id)
        )).scalar_one_or_none()
        if not fm:
            fm = FilmmakerProfile(id=str(uuid.uuid4()), user_id=fm_user.id,
                                  bio="Public-domain and Creative Commons films, streamed from the Internet Archive (demo account).")
            db.add(fm)
            await db.flush()

        for i, (name, cat, year, runtime, editorial, fan, views, synopsis, video, ia_item) in enumerate(CATALOG):
            slug = _slug(name)
            if slug in existing_slugs:
                continue
            db.add(Title(
                id=str(uuid.uuid4()), filmmaker_id=fm.id,
                title=name, slug=slug, synopsis=synopsis,
                category=ContentCategory(cat), year=year,
                runtime_minutes=runtime, rating="NR",
                tags=_tags(name, cat, year), is_free=True,
                rent_credits=0, buy_credits=0,
                poster_url=f"{IA_IMG}/{ia_item}",
                hls_manifest_url=video,
                drm_enabled=False, status=ContentStatus.LIVE,
                published_at=now - timedelta(days=i * 3),
                view_count=views,
                completion_rate=round(0.55 + fan * 0.4, 3),
                fan_vote_score=fan, editorial_score=editorial,
                revenue_velocity=float(views // 10),
            ))
        await db.commit()
        logger.info("bazzy_video.demo_seeded",
                    titles=sum(_slug(r[0]) not in existing_slugs for r in CATALOG))
