/**
 * Hand-curated list of well-known weak passwords (lower-case). Checked by
 * validatePasswordPolicy after normalisation (trailing digits/symbols stripped,
 * leetspeak decoded). Deliberately embedded rather than downloaded.
 */
const RAW = `
password passw0rd passwort password1 password12 password123 password1234 pass pass123 pass1234 passpass
admin admin123 administrator adminadmin root root123 toor guest guest123 user user123 test test123 testing
temp temp123 default demo demo123 sample letmein letmein1 letmein123 welcome welcome1 welcome123 welcome2
login login123 logon access access14 master master123 mustang dragon shadow monkey football soccer baseball
basketball hockey cricket tennis golf rugby batman superman spiderman ironman hulk captain thor wolverine
starwars startrek pokemon naruto sasuke goku mario luigi zelda minecraft fortnite roblox hello hello123
hellohello iloveyou iloveyou1 iloveu iloveyou2 loveyou lovely lover love123 loveme sunshine princess
princess1 angel angel123 angels butterfly flower flowers rainbow cookie chocolate cheese banana apple
orange strawberry cherry peaches coffee pepper ginger summer winter spring autumn december january
february march april june july august september october november monday tuesday wednesday thursday friday
saturday sunday michael jennifer jessica jordan joshua daniel andrew matthew thomas charlie george robert
richard william david james john joseph anthony nicole ashley amanda melissa stephanie samantha hannah
jasmine victoria elizabeth sarah emily emma olivia sophia isabella abigail madison chloe lily hunter
harley ranger tigger buster maggie cooper bailey jackson soccer1 killer trustno1 whatever qazwsx
qazwsxedc zaq12wsx 1qaz2wsx 1q2w3e4r 1q2w3e 1q2w3e4r5t 1q2w3e4r5t6y qwerty qwerty1 qwerty12 qwerty123
qwerty1234 qwertyuiop qwertyui qwertz qwe123 qweasd qweasdzxc qweqwe asdf asdfgh asdfghjk asdfghjkl
asdf1234 asdfasdf zxcvbn zxcvbnm zxcvbnm1 zxcv1234 azerty azerty123 abc123 abc1234 abc12345 abcabc
abcd1234 abcdef abcdefg abcdefgh abcdefghi abcdefghij 123456 1234567 12345678 123456789 1234567890
12345 1234 123 12 1 111111 11111111 1111111111 000000 00000000 0000000000 123123 123321 654321 666666
696969 121212 112233 111222 123qwe 123abc 123asd 1234qwer 12341234 123456a 123456q a123456 q123456
qwerty123456 password! password. 987654321 9876543210 0987654321 147258369 159753 159357 753951
741852963 789456123 456789 258456 135790 246810 13579 24680 1357924680 2468013579 112358 101010 010101
131313 202020 777777 888888 999999 555555 444444 333333 222222 7777777 88888888 99999999 123654 321654
123789 321123 11223344 55555555 12121212 13131313 1020304050 102030 10203 1111 2222 3333 4444 5555 6666
7777 8888 9999 0000 2000 2001 2002 2003 2004 2005 2006 2007 2008 2009 2010 2011 2012 2013 2014 2015
2016 2017 2018 2019 2020 2021 2022 2023 2024 2025 2026 1990 1991 1992 1993 1994 1995 1996 1997 1998
1999 1980 1985 1970 computer computer1 internet internet1 network server servers system security secure
secret secret123 private public gateway monitor keyboard mouse laptop desktop windows windows1 linux
ubuntu android iphone samsung google google123 yahoo hotmail gmail facebook twitter instagram youtube
snapchat tiktok whatsapp skype linkedin amazon microsoft apple123 oracle mysql postgres database
sqlserver changeme change123 changeit changeme1 newpass newpassword newpass123 oldpassword mypass
mypassword mypassword1 mypass123 yourpassword yourpass userpass userpassword adminpass adminpassword
rootpass rootpassword pa55word pa55w0rd p4ssw0rd p4ssword p455word p@ssword p@ssw0rd passwd passwd1
passw0rd1 passcode pass1 pass12 iloveyou! abc abc12 aaaaaa aaaaaaaa aaa111 aaaa1111 aa123456 aaaaaaa1
zzzzzz xxxxxx xxxxxxxx qqqqqq qqqqqqqq wwwwww eeeeee rrrrrr tttttt yyyyyy uuuuuu iiiiii oooooo pppppp
asasas sssss dddddd ffffff gggggg hhhhhh jjjjjj kkkkkk llllll cccccc vvvvvv bbbbbb nnnnnn mmmmmm
mother father brother sister family friends friend friendship forever freedom liberty america england
london paris canada australia germany france italy spain japan china india srilanka colombo kandy galle
lanka ceylon sinhala tamil buddha ganesh krishna shiva lotus elephant tiger lion eagle panther phoenix
falcon cobra viper scorpion spider wolf bear horse puppy kitten kitty doggie doggy fluffy snoopy garfield
mickey minnie donald goofy disney tinkerbell barbie hellokitty spongebob simpson simpsons homer bart
family guy cartman kenny shrek matrix neo trinity morpheus avatar titanic terminator predator alien
rocky rambo bond jamesbond hollywood bollywood cinema movie movies music guitar piano drums violin singer
dancer dance party disco rock metal punk reggae hiphop rapper eminem beatles metallica nirvana acdc
madonna shakira rihanna beyonce justin bieber taylor swift elvis marley lakers yankees chelsea arsenal
liverpool manutd barcelona realmadrid juventus bayern messi ronaldo beckham rooney neymar federer nadal
tiger1 jordan23 kobe lebron cowboys eagles steelers packers patriots giants raiders redskins dolphins
ferrari porsche lamborghini mercedes bmw audi toyota honda nissan mazda suzuki yamaha kawasaki harley1
corvette mustang1 camaro charger viper1 mercury jaguar bentley rollsroyce tesla hyundai kia volvo
nothing something anything everything nobody everybody someone anyone secret1 hidden mystery magic
wizard witch ghost zombie vampire demon devil satan god jesus christ church heaven hell angel1 holy
blessed faith hope trust peace happy happy123 smile funny crazy cool cool123 super super123 awesome
amazing great best best123 winner champion legend legend1 hero king queen prince knight warrior ninja
samurai pirate captain1 soldier army navy marine sniper rebel outlaw gangster mafia scarface godfather
money money1 dollar rich gold silver diamond platinum bitcoin crypto lottery casino poker blackjack
dollars million millionaire business company office work worker boss manager director sales marketing
finance account accounts accounting payroll invoice billing inventory customer client supplier vendor
bizos bizflow bizos123 bizflow123 company1 company123 office123 welcome01 welcome@123 admin@123 admin1
admin12 admin1234 admin2020 admin2024 admin2025 administrator1 sysadmin sysadmin1 superuser supervisor
operator manager1 manager123 employee employee1 staff staff123 student student1 teacher school college
university library football1 baseball1 soccer123 hockey1 killer1 master1 shadow1 shadow123 monkey1
monkey123 dragon1 dragon123 sunshine1 princess123 iloveyou123 babygirl babygirl1 babyboy honey sweety
sweetie sweetheart cutie cutiepie darling beautiful pretty gorgeous handsome sexy sexy123 hottie baby
baby123 mommy daddy mama papa grandma grandpa ilovemom ilovedad ilovemymom lovelove loveu forever1
always always1 never together tonight today tomorrow yesterday morning night midnight sunrise sunset
moonlight starlight star stars moon sun sky ocean river mountain forest garden beach island paradise
jungle desert thunder lightning storm hurricane tornado blizzard volcano earthquake galaxy universe
planet jupiter saturn venus mars pluto neptune orion apollo atlas titan zeus hercules achilles spartan
trojan roman caesar napoleon alexander viking odin loki valhalla excalibur camelot merlin gandalf frodo
hobbit legolas aragorn hogwarts potter harrypotter dumbledore voldemort hermione gryffindor slytherin
snowball snowflake icecream cupcake pancake muffin pizza pizza123 burger hotdog sandwich popcorn candy
cookies brownie lollipop jellybean bubblegum skittles pepsi cocacola sprite fanta redbull whiskey vodka
tequila brandy bourbon guinness heineken budweiser beer beer123 wine cheers party1 drunk smoker
marijuana cannabis weed420 420420 blaze789 test1234 testtest testpass testpassword test12345 tester
qwerty!  qwerty@123 qwerty#123 q1w2e3r4 q1w2e3r4t5 q1w2e3 qazxsw qazxswedc 1qazxsw2 zaq1xsw2 !qaz2wsx
`;

export const COMMON_PASSWORDS: ReadonlySet<string> = new Set(
  RAW.split(/\s+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length > 0),
);
