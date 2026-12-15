"""Self-contained behavioral checks copied into the separate verifier, never the task workspace."""


def requirements():
    from packaging.requirements import Requirement, InvalidRequirement
    from packaging.specifiers import SpecifierSet

    for version in ("vendor", "local==="):
        for suffix in (",>= 2", " , != 4.2", ", < 7, >= 1"):
            spec = "===" + version + suffix
            req = Requirement(f"Demo[test] ({spec}) ; python_version >= '3'")
            assert req.specifier == SpecifierSet(spec)
            assert req.extras == {"test"} and req.marker.evaluate({"python_version": "3.9"})
    assert Requirement("demo===abc===").specifier == SpecifierSet("===abc===")
    assert Requirement("demo>= 1,===local").specifier == SpecifierSet(">=1,===local")
    for bad in ("demo===local,>=", "demo===x,what", "demo(===x,!= 1", "demo>= 2 nonsense"):
        try:
            Requirement(bad)
        except InvalidRequirement:
            continue
        raise AssertionError(bad)


def spans():
    from markdown import Markdown

    md = Markdown()
    for text, result in [
        ("``left```inside```right", "``left<code>inside</code>right"),
        ("``a```b`", "<code>`a```b</code>"), ("``a`b```", "<code>`a</code>b```"),
        ("``x`y``", "<code>x`y</code>"), ("`<&`", "<code>&lt;&amp;</code>"),
        ("`one`\n\n`two", "<code>one</code></p>\n<p>`two"),
        (r"\`x\`", "`x`"), ("`a` and `b`", "<code>a</code> and <code>b</code>"),
        (r"\``" * 20000, "``" * 20000),
    ]:
        assert md.reset().convert(text) == f"<p>{result}</p>"


def options():
    import click
    import warnings

    def parse(params, args, normalize=str.lower):
        cmd = click.Command('demo', params=params, context_settings={'token_normalize_func': normalize})
        return cmd.make_context('demo', args).params

    flags = [click.Option(['-a', 'add'], is_flag=True), click.Option(['-A', 'all'], is_flag=True)]
    for group, names, fn in [(flags, ('-a', '-A'), str.lower), (flags[::-1], ('-a', '-A'), str.upper),
                             ([click.Option(['-t/-T'])], ('-t', '-T'), str.lower),
                             ([click.Option(['--old']), click.Option(['--new'])], ('--old', '--new'),
                              lambda s: s.replace('old', 'new'))]:
        try:
            parse(group, [], fn)
        except TypeError as exc:
            assert all(name in str(exc) for name in names)
        else:
            raise AssertionError('unreachable option')
    assert parse(flags, ['-a'], None) == {'add': True, 'all': False}
    assert parse([click.Option(['--Key', '--key'])], ['--KEY', '42']) == {'key': '42'}
    with warnings.catch_warnings(record=True) as events:
        warnings.simplefilter('always')
        assert parse([click.Option(['--id']), click.Option(['--id'])], ['--ID', '1']) == {'id': '1'}
        assert any(issubclass(e.category, UserWarning) for e in events)


def dotenv():
    from dotenv import dotenv_values, set_key
    from pathlib import Path
    from tempfile import TemporaryDirectory

    with TemporaryDirectory() as folder:
        path = Path(folder) / '.env'
        for val in ["C:\\dir\\", "abc\\\\", "\\'", "a'b", "two\nlines", "\\t", ""]:
            path.write_text('OTHER=original\n')
            set_key(path, 'K', val)
            set_key(path, 'TAIL', 'done')
            assert dotenv_values(path) == {'OTHER': 'original', 'K': val, 'TAIL': 'done'}
        for quote in ['"', "'"]:
            path.write_text(f'K={quote}dir\\\\{quote}\nTAIL={quote}text{quote}\n')
            assert dotenv_values(path) == {'K': 'dir\\', 'TAIL': 'text'}
        path.write_text('K="a\\nb"\n')
        assert dotenv_values(path)['K'] == 'a\nb'


def numbers():
    from decimal import Decimal
    from more_itertools import numeric_range

    n = 10**32
    args = [(1, n, 3), (1, n - 1, 3), (n, 0, -2), (n, 1, -2), (1, n, 1),
            (0, n, 3), (1, 1, 3), (2, 0, 1), (2, 3, 1), (2, 4, 9)]
    for a in args:
        value = numeric_range(*a)
        assert hash(value) == hash(range(*a))
        for b in args:
            assert (value == numeric_range(*b)) == (range(*a) == range(*b))
    assert list(numeric_range(0, 1, Decimal('0.5'))) == [0, Decimal('0.5')]
    try:
        len(numeric_range(n))
    except OverflowError:
        return
    raise AssertionError('expected overflow')


def schedule():
    from validators import cron, ValidationError

    for expr in ['0,10-59/7 2-16/2 * * 7', '5/2,*/4 * 1-31/4 1,2-12/2 0-7/2', '*/2 0 * * 0']:
        assert cron(expr) is True
    for item in ['*/0', '0-60/3', '1-2//3', '2-1/2', '2/3,', '1,,3', '/2', '1/2/3', '*/-2']:
        assert isinstance(cron(item + ' * * * *'), ValidationError)
    for expr in ['* 0-24/2 * * *', '* * 0/1 * *', '* * * 1-13/2 *', '* * * * 1,8/2']:
        assert not cron(expr)
